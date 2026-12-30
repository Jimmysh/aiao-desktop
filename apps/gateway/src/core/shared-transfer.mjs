import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { failure } from './shared-folders.mjs';

/** 共享文件夹的几种入口共用的收发：正文、内容下载和上传，以及原因码对应的状态。 */
const BODY_TIMEOUT_MS = 5000;
/** 传内容时两次数据之间最长的空档；停住不发也不断开的连接到时就放弃。 */
const IDLE_MS = 60_000;
/** 出错时先收完这么多剩余内容再回应；直接断开的话，对方只看到网络错误，看不到原因。 */
const DRAIN_LIMIT = 8 * 1024 * 1024;

export const STATUS = {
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
  full: 507
};

export const etag = version => `"${version}"`;
export const readTag = value => /^"([\w-]{1,128})"$/u.exec(value ?? '')?.[1];

/** 收下一份小的正文；超过 `limit` 就拒绝。 */
export async function readBody(req, limit) {
  const timer = setTimeout(() => req.destroy(), BODY_TIMEOUT_MS);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) throw failure('invalid');
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks);
}

/** 回应错误之前收掉剩余的内容（分块传的没有总长）；太多、或已经中止就不收了，回应后关掉连接，不把它当成下一个请求。 */
export async function drain(req, res, signal) {
  if (!signal?.aborted && !req.complete && !req.destroyed && !(Number(req.headers['content-length']) > DRAIN_LIMIT))
    await readBody(req, DRAIN_LIMIT).catch(() => undefined);
  if (!req.complete && !res.headersSent) res.setHeader('Connection', 'close');
}

/** 只支持一段；格式不对或多段时按整个文件返回，符合 HTTP 对 Range 的规定。 */
function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'unsatisfiable' : { start, end };
}

/** 发出一个打开的文件并关闭它；对方由此拿到或确认了内容时返回真。 */
export async function sendFile(req, res, file, signal) {
  const stop = AbortSignal.any([signal, file.signal]);
  try {
    const wanted = readTag(req.headers['if-match']);
    if (req.headers['if-match'] && wanted !== file.version) throw failure('conflict');
    res.setHeader('ETag', etag(file.version));
    res.setHeader('Accept-Ranges', 'bytes');
    if (readTag(req.headers['if-none-match']) === file.version) {
      res.writeHead(304).end();
      return true;
    }
    const range = rangeOf(req.headers.range, file.size);
    if (range === 'unsatisfiable') {
      res.setHeader('Content-Range', `bytes */${file.size}`);
      res.writeHead(416).end();
      return false;
    }
    const { start, end } = range ?? { start: 0, end: file.size - 1 };
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
    /* 类型固定：内容来自别人的磁盘，不能让浏览器把它当成这个地址下的网页执行。 */
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', Math.max(0, end - start + 1));
    res.writeHead(range ? 206 : 200);
    if (req.method === 'HEAD' || end < start) {
      res.end();
      return req.method !== 'HEAD';
    }
    res.setTimeout(IDLE_MS, () => res.destroy());
    const content = file.handle.createReadStream({ start, end, autoClose: false });
    await pipeline(content, res, { signal: stop, end: false });
    /* 读的途中文件被截短：直接断开，让对方知道没收全，而不是一直等剩下的字节。 */
    if (content.bytesRead !== end - start + 1) {
      res.destroy();
      return false;
    }
    res.end();
    return true;
  } finally {
    await file.handle.close();
  }
}

/** 收下内容写进 {@link sharedFiles} 打开的文件，核对无误才换上去；返回新的条目。 */
export async function receiveFile(req, file, signal, { sha256, size } = {}) {
  const stop = AbortSignal.any([signal, file.signal]);
  const abort = () => req.destroy(failure(file.signal.aborted ? 'read_only' : 'cancelled'));
  req.setTimeout(IDLE_MS, () => req.destroy(failure('cancelled')));
  stop.addEventListener('abort', abort, { once: true });
  try {
    if (stop.aborted) throw failure('cancelled');
    const hash = sha256 && createHash('sha256');
    let received = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      hash?.update(chunk);
      received += chunk.length;
      await file.write(chunk);
    }
    /* 连接中途断开时，读取也可能正常结束；没收全就不能换上去。 */
    if (!req.complete || stop.aborted || (size !== undefined && received !== size)) throw failure('cancelled');
    if (hash && hash.digest('hex') !== sha256) throw failure('checksum');
    return await file.commit();
  } finally {
    stop.removeEventListener('abort', abort);
    await file.discard();
  }
}
