import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { reasonOf } from './shared-files.mjs';
import { failure } from './shared-folders.mjs';
import { GIT_STATUS } from './shared-git.mjs';

/** 接口版本写在路径里；不兼容的改动换新的版本号。 */
export const SHARED_PREFIX = '/files/';
const VERSION = 'v1/';
const JSON_LIMIT = 256 * 1024;
const JSON_TIMEOUT_MS = 5000;
/** 传内容时两次数据之间最长的空档；停住不发也不断开的连接到时就放弃。 */
const IDLE_MS = 60_000;
/** 出错时先收完这么多剩余内容再回应；直接断开的话，浏览器只看到网络错误，看不到原因。 */
const DRAIN_LIMIT = 8 * 1024 * 1024;
const MAX_IDS = 1000;
/** 记住多少个「标识 → 位置」。桌面总是先列出再按标识取，记不住的会重新列出。 */
const MAX_LOCATIONS = 200_000;

const STATUS = {
  invalid: 400,
  not_directory: 400,
  is_directory: 400,
  unsupported: 400,
  locked: 403,
  outside: 403,
  special: 403,
  read_only: 403,
  permission: 403,
  missing: 404,
  exists: 409,
  conflict: 412,
  checksum: 422,
  version_required: 428,
  cancelled: 499,
  unavailable: 500,
  full: 507,
  ...GIT_STATUS
};

const etag = version => `"${version}"`;
const readTag = value => /^"([\w-]{1,128})"$/u.exec(value ?? '')?.[1];

async function readJson(req) {
  if (!/^application\/json(?:;|$)/iu.test(req.headers['content-type'] ?? '')) throw failure('invalid');
  const timer = setTimeout(() => req.destroy(), JSON_TIMEOUT_MS);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > JSON_LIMIT) throw failure('invalid');
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // 下面统一按格式错误处理。
  }
  throw failure('invalid');
}

async function drain(req) {
  if (req.complete || req.destroyed || !(Number(req.headers['content-length']) <= DRAIN_LIMIT)) return;
  const timer = setTimeout(() => req.destroy(), JSON_TIMEOUT_MS);
  try {
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false }))
      if ((size += chunk.length) > DRAIN_LIMIT) return;
  } catch {
    // 对方已经断开，不用再回应。
  } finally {
    clearTimeout(timer);
  }
}

/** 只支持一段；格式不对或多段时按整个文件返回，符合 HTTP 对 Range 的规定。 */
function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'unsatisfiable' : { start, end };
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

  async function download({ req, res, query, signal }) {
    const file = await files.openFile(query.get('share'), query.get('path'));
    const stop = AbortSignal.any([signal, file.signal]);
    try {
      const wanted = readTag(req.headers['if-match']);
      if (req.headers['if-match'] && wanted !== file.version) throw failure('conflict');
      res.setHeader('ETag', etag(file.version));
      res.setHeader('Accept-Ranges', 'bytes');
      if (readTag(req.headers['if-none-match']) === file.version) return void res.writeHead(304).end();
      const range = rangeOf(req.headers.range, file.size);
      if (range === 'unsatisfiable') {
        res.setHeader('Content-Range', `bytes */${file.size}`);
        return void res.writeHead(416).end();
      }
      const { start, end } = range ?? { start: 0, end: file.size - 1 };
      if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
      /* 类型固定：内容来自别人的磁盘，不能让浏览器把它当成这个地址下的网页执行。 */
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Length', Math.max(0, end - start + 1));
      res.writeHead(range ? 206 : 200);
      if (req.method === 'HEAD' || end < start) return void res.end();
      res.setTimeout(IDLE_MS, () => res.destroy());
      const content = file.handle.createReadStream({ start, end, autoClose: false });
      await pipeline(content, res, { signal: stop, end: false });
      /* 读的途中文件被截短：直接断开，让桌面知道没收全，而不是一直等剩下的字节。 */
      if (content.bytesRead !== end - start + 1) return void res.destroy();
      res.end();
    } finally {
      await file.handle.close();
    }
  }

  async function upload({ req, query, signal }) {
    const create = req.headers['if-none-match'] === '*';
    const version = create ? null : readTag(req.headers['if-match']);
    if (version === undefined) throw failure('version_required');
    const expected = req.headers['aiao-content-sha256'];
    if (expected !== undefined && !/^[\da-f]{64}$/u.test(expected)) throw failure('invalid');
    const file = await files.writeFile(query.get('share'), query.get('path'), version);
    const stop = AbortSignal.any([signal, file.signal]);
    const abort = () => req.destroy(failure(file.signal.aborted ? 'read_only' : 'cancelled'));
    req.setTimeout(IDLE_MS, () => req.destroy(failure('cancelled')));
    stop.addEventListener('abort', abort, { once: true });
    try {
      if (stop.aborted) throw failure('cancelled');
      const hash = createHash('sha256');
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        hash.update(chunk);
        await file.write(chunk);
      }
      /* 连接中途断开时，读取也可能正常结束；没收全就不能换上去。 */
      if (!req.complete || stop.aborted) throw failure('cancelled');
      if (expected && hash.digest('hex') !== expected) throw failure('checksum');
      const entry = await file.commit();
      remember([entry]);
      return { status: create ? 201 : 200, body: { entry }, version: entry.version };
    } finally {
      stop.removeEventListener('abort', abort);
      await file.discard();
    }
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
      await drain(req);
      /* 剩下的内容太多，没收完就关掉连接，不把它当成下一个请求。 */
      if (!req.complete) res.setHeader('Connection', 'close');
      send(STATUS[code] ?? 500, { error: STATUS[code] ? code : 'unavailable' });
    }
  };
}
