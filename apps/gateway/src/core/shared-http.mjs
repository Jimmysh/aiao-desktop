import { reasonOf } from './shared-files.mjs';
import { failure } from './shared-folders.mjs';
import { GIT_STATUS } from './shared-git.mjs';
import { STATUS as COMMON, drain, etag, readBody, readTag, receiveFile, sendFile } from './shared-transfer.mjs';

/** 接口版本写在路径里；不兼容的改动换新的版本号。 */
export const SHARED_PREFIX = '/files/';
const VERSION = 'v1/';
const JSON_LIMIT = 256 * 1024;
const MAX_IDS = 1000;
/** 记住多少个「标识 → 位置」。桌面总是先列出再按标识取，记不住的会重新列出。 */
const MAX_LOCATIONS = 200_000;

const STATUS = { ...COMMON, ...GIT_STATUS };

async function readJson(req) {
  if (!/^application\/json(?:;|$)/iu.test(req.headers['content-type'] ?? '')) throw failure('invalid');
  const body = await readBody(req, JSON_LIMIT);
  try {
    const value = JSON.parse(body.toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // 下面统一按格式错误处理。
  }
  throw failure('invalid');
}

/**
 * 共享文件夹的 HTTP 接口。调用前来源已经核对过；这里核对会话凭据，并让每个请求随撤销配对一起中止。
 * `lease(req)` 返回这次会话的中止信号，凭据无效时返回空。
 */
export function sharedHttp({ folders, files, extra = {} }) {
  const locations = new Map();

  function remember(entries) {
    for (const { id, share, path } of entries) {
      locations.delete(id);
      locations.set(id, { share, path });
    }
    for (const id of locations.keys()) {
      if (locations.size <= MAX_LOCATIONS) break;
      locations.delete(id);
    }
  }

  const limitOf = (value, fallback, max) => {
    const limit = value === undefined || value === null ? fallback : Number(value);
    if (!Number.isSafeInteger(limit) || limit < 1) throw failure('invalid');
    return Math.min(limit, max);
  };

  async function listing(share, path, after, limit) {
    const page = await files.list(share, path, { after: after ?? undefined, limit });
    remember(page.entries);
    return page;
  }

  /** 按标识取条目：位置上已经是别的东西时不返回，桌面据此清掉旧的那条。 */
  async function byIds({ ids }) {
    if (!Array.isArray(ids) || ids.length > MAX_IDS) throw failure('invalid');
    const rows = await Promise.all(
      ids.map(async id => {
        const found = locations.get(id);
        const row = found && (await files.entry(found.share, found.path).catch(() => null));
        return row?.id === id ? row : null;
      })
    );
    return { entries: rows.filter(Boolean) };
  }

  const download = async ({ req, res, query, signal }) =>
    void (await sendFile(req, res, await files.openFile(query.get('share'), query.get('path')), signal));

  async function upload({ req, query, signal }) {
    const create = req.headers['if-none-match'] === '*';
    const version = create ? null : readTag(req.headers['if-match']);
    if (version === undefined) throw failure('version_required');
    const sha256 = req.headers['aiao-content-sha256'];
    if (sha256 !== undefined && !/^[\da-f]{64}$/u.test(sha256)) throw failure('invalid');
    const file = await files.writeFile(query.get('share'), query.get('path'), version);
    const entry = await receiveFile(req, file, signal, { sha256 });
    remember([entry]);
    return { status: create ? 201 : 200, body: { entry }, version: entry.version };
  }

  const changed = async (work, status = 200) => {
    const entry = await work;
    remember([entry]);
    return { status, body: { entry } };
  };

  const routes = {
    'GET shares': () => ({ body: { version: 1, shares: folders.list() } }),
    'GET entries': async ({ query }) => {
      const share = query.get('share');
      const path = query.get('path') ?? '';
      const page = await listing(share, path, query.get('after'), limitOf(query.get('limit'), 10_000, 10_000));
      return { body: { entry: await files.entry(share, path), ...page } };
    },
    'GET summary': async ({ query }) => ({ body: await files.summary(query.get('share'), query.get('path')) }),
    'POST metadata': async ({ body }) => {
      const page = await listing(body.share, body.parent, body.after, limitOf(body.limit, 1000, 10_000));
      const rows = page.entries.map(({ id, updatedAt }) => ({ id, updatedAt }));
      return { body: { rows, ...(page.next && { next: page.next }) } };
    },
    'POST by-ids': async ({ body }) => ({ body: await byIds(body) }),
    'POST directories': ({ body }) => changed(files.makeDirectory(body.share, body.path), 201),
    'POST move': ({ body }) => changed(files.move(body.share, body.path, body.version, body.to)),
    'POST copy': ({ body, signal }) => changed(files.copy(body.share, body.path, body.version, body.to, signal), 201),
    'POST delete': async ({ body }) => {
      await files.remove(body.share, body.path, body.version);
      return { status: 204 };
    },
    'POST search': async ({ body, signal }) => {
      const found = await files.search(body.share, body.path ?? '', body.query, {
        limit: limitOf(body.limit, 200, 1000),
        signal
      });
      remember(found.entries);
      return { body: found };
    },
    'GET content': download,
    'HEAD content': download,
    'PUT content': upload,
    ...extra
  };
  const methods = new Map();
  for (const route of Object.keys(routes)) {
    const [method, name] = route.split(' ');
    methods.set(name, [...(methods.get(name) ?? []), method]);
  }

  return async function handle(req, res, lease) {
    const url = new URL(req.url, 'http://gateway.invalid');
    const route = url.pathname.slice(SHARED_PREFIX.length);
    const current = route.startsWith(VERSION);
    const name = route.slice(VERSION.length);
    const allowed = current ? methods.get(name) : undefined;
    const send = (status, body) => {
      if (res.headersSent || res.destroyed) return void res.destroy();
      if (body) res.setHeader('Content-Type', 'application/json');
      res.writeHead(status).end(body && JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') {
      if (!allowed) return send(404);
      res.setHeader('Access-Control-Allow-Methods', allowed.join(', '));
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, If-Match, If-None-Match, Range, Aiao-Content-Sha256'
      );
      /* 预检结果只说明允许哪些请求头，不含权限；记住它，每次保存就不用多跑一个来回。 */
      res.setHeader('Access-Control-Max-Age', '600');
      return send(204);
    }
    const session = lease();
    if (!session) return send(401, { error: 'unauthorized' });
    res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Range, Accept-Ranges');
    if (!current) return send(404, { error: 'unsupported_version', versions: [1] });
    if (!allowed) return send(404, { error: 'unsupported' });
    const work = routes[`${req.method} ${name}`];
    if (!work) return send(405, { error: 'unsupported' });
    const closed = new AbortController();
    res.once('close', () => closed.abort());
    const signal = AbortSignal.any([session, closed.signal]);
    try {
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      const result = await work({ req, res, query: url.searchParams, body, signal });
      if (!result) return;
      if (session.aborted) return send(401, { error: 'unauthorized' });
      if (result.version) res.setHeader('ETag', etag(result.version));
      send(result.status ?? 200, result.body);
    } catch (error) {
      if (signal.aborted && res.headersSent) return void res.destroy();
      const code = reasonOf(error);
      await drain(req, res, signal);
      send(STATUS[code] ?? 500, { error: STATUS[code] ? code : 'unavailable' });
    }
  };
}
