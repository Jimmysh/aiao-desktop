import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { on, once } from 'node:events';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import { startLoopback } from './loopback.mjs';
import { inspectFolder } from './shared-folders.mjs';
import { createShared, sharedFromEnvironment } from './shared.mjs';

const origin = 'http://127.0.0.1:4411';
const MiB = 1024 * 1024;

async function start(t, { writable = true } = {}) {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shared-http-')));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const root = join(outside, 'project');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), '0123456789');
  const folder = await inspectFolder(root);
  const folders = createShared();
  folders.set([{ ...folder, writable }]);
  const gateway = await startLoopback(origin, { cwd: '.', env: {}, folders });
  t.after(() => gateway.close());
  const pair = async () => {
    const headers = { origin, Authorization: `Bearer ${gateway.issue()}` };
    return (await (await fetch(gateway.url + '/pair', { method: 'POST', headers })).json()).token;
  };
  const token = await pair();
  const headers = { origin, Authorization: `Bearer ${token}` };
  const share = folder.id;
  const urlOf = (name, query) => `${gateway.url}/files/v1/${name}?${new URLSearchParams(query)}`;
  const call = (name, { query = {}, headers: more, ...init } = {}) =>
    fetch(urlOf(name, query), { ...init, headers: { ...headers, ...more } });
  const post = async (name, body) => {
    const response = await call(name, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ share, ...body })
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
  const content = (path, init) => call('content', { ...init, query: { share, path } });
  const put = async (path, body, more) => {
    const response = await content(path, { method: 'PUT', body, headers: more });
    return { status: response.status, etag: response.headers.get('etag'), body: await response.json() };
  };
  const entry = async path => {
    const cut = path.lastIndexOf('/');
    const page = await (await call('entries', { query: { share, path: path.slice(0, Math.max(0, cut)) } })).json();
    return page.entries.find(found => found.path === path);
  };
  return {
    root,
    outside,
    folder,
    folders,
    gateway,
    share,
    token,
    headers,
    pair,
    urlOf,
    call,
    post,
    content,
    put,
    entry
  };
}

/** 先发一半内容再停下，用来在上传途中做别的事。 */
async function halfUpload(t, { urlOf, headers, share }, path, more, size = 4 * MiB) {
  const req = request(urlOf('content', { share, path }), {
    method: 'PUT',
    headers: { ...headers, ...more, 'Content-Length': size }
  });
  t.after(() => req.destroy());
  /* 网关可能先回应再断开，也可能直接断开，两种都算结束。 */
  const ended = new Promise(resolve => {
    req.once('response', response => resolve(response.resume()));
    req.on('error', resolve);
  });
  req.write(Buffer.alloc(size / 2, 1));
  return { req, ended };
}

async function until(check, message) {
  const deadline = Date.now() + 1000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('没有凭据、凭据不对、来源未批准时全部拒绝，不透露共享名称', async t => {
  const { gateway, headers, urlOf, token, root } = await start(t);
  for (const [url, init, status] of [
    [urlOf('shares', {}), { headers: { origin } }, 401],
    [urlOf('shares', {}), { headers: { origin, Authorization: `Bearer ${'x'.repeat(43)}` } }, 401],
    [urlOf('shares', { token }), { headers: { origin } }, 401],
    [urlOf('shares', {}), { headers: { ...headers, origin: 'https://evil.example' } }, 403],
    [urlOf('shares', {}), { headers: { Authorization: headers.Authorization } }, 403],
    [gateway.url + '/files/v2/shares', { headers: { origin } }, 401]
  ]) {
    const response = await fetch(url, init);
    assert.equal(response.status, status);
    assert.ok(!(await response.text()).includes('project'));
  }
  const shares = await (await fetch(urlOf('shares', {}), { headers })).text();
  assert.ok(shares.includes('"name":"project"'));
  assert.ok(!shares.includes(root), '共享列表里没有绝对路径');
});

test('不认识的版本、接口和方法分别说明；预检允许需要的请求头', async t => {
  const { gateway, headers, urlOf } = await start(t);
  const version = await fetch(gateway.url + '/files/v2/shares', { headers });
  assert.equal(version.status, 404);
  assert.deepEqual(await version.json(), { error: 'unsupported_version', versions: [1] });
  assert.equal((await fetch(urlOf('nothing', {}), { headers })).status, 404);
  assert.equal((await fetch(urlOf('shares', {}), { method: 'DELETE', headers })).status, 405);
  const preflight = await fetch(urlOf('content', {}), { method: 'OPTIONS', headers: { origin } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /PUT/u);
  assert.match(preflight.headers.get('access-control-allow-headers'), /If-Match/u);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal((await fetch(urlOf('nothing', {}), { method: 'OPTIONS', headers: { origin } })).status, 404);
});

test('没有共享能力的网关不提供这些接口', async t => {
  const gateway = await startLoopback(origin, { cwd: '.', env: {} });
  t.after(() => gateway.close());
  assert.equal((await fetch(gateway.url + '/files/v1/shares', { headers: { origin } })).status, 404);
});

test('列出、比对和按标识取：只有变化的条目需要重新取', async t => {
  const { root, share, call, post } = await start(t);
  await writeFile(join(root, 'src/a.ts'), 'a');
  await writeFile(join(root, 'src/b.ts'), 'b');
  const first = await post('metadata', { parent: 'src' });
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first.body.rows[0]).sort(), ['id', 'updatedAt']);
  const known = new Map(first.body.rows.map(row => [row.id, row.updatedAt]));

  await new Promise(resolve => setTimeout(resolve, 5));
  await writeFile(join(root, 'src/b.ts'), 'changed');
  await writeFile(join(root, 'src/c.ts'), 'c');
  await rm(join(root, 'src/a.ts'));
  const second = await post('metadata', { parent: 'src' });
  const stale = second.body.rows.filter(row => !(known.get(row.id) >= row.updatedAt)).map(row => row.id);
  const rows = await post('by-ids', { ids: [...stale, first.body.rows[0].id, 'unknown'] });
  assert.deepEqual(
    rows.body.entries.map(entry => [entry.name, entry.size]),
    [
      ['b.ts', 7],
      ['c.ts', 1]
    ]
  );
  assert.equal(second.body.rows.length, 2);

  const paged = await post('metadata', { parent: 'src', limit: 1 });
  assert.equal(paged.body.next, 'b.ts');
  assert.equal((await post('metadata', { parent: 'src', limit: 1, after: 'b.ts' })).body.next, undefined);
  const page = await (await call('entries', { query: { share } })).json();
  assert.equal(page.entry.name, 'project');
  assert.equal(page.entry.parent, null);
  assert.deepEqual(
    page.entries.map(entry => entry.name),
    ['README.md', 'src']
  );
  assert.equal((await call('entries', { query: { share, limit: 0 } })).status, 400);
  assert.equal((await call('entries', { query: { share: 'gone' } })).status, 404);
  assert.equal((await post('by-ids', { ids: 'all' })).status, 400);
});

test('读不到内容的条目按标识也能取到，桌面才能显示它的名字', async t => {
  const { root, post } = await start(t);
  await writeFile(join(root, 'credentials.json'), '{}');
  await symlink('/', join(root, 'away'));
  const { rows } = (await post('metadata', { parent: '' })).body;
  const { entries } = (await post('by-ids', { ids: rows.map(({ id }) => id) })).body;
  assert.equal(entries.length, rows.length);
  const blocked = new Map(entries.map(({ name, blocked, size }) => [name, [blocked, size]]));
  assert.deepEqual(blocked.get('credentials.json'), ['locked', 0]);
  assert.deepEqual(blocked.get('away'), ['outside', 0]);
});

test('标识对应的位置换成别的东西后，不会把新内容当成旧条目返回', async t => {
  const { root, post } = await start(t);
  const [readme] = (await post('metadata', { parent: '' })).body.rows;
  await writeFile(join(root, 'other'), 'other');
  await rename(join(root, 'other'), join(root, 'README.md'));
  assert.deepEqual((await post('by-ids', { ids: [readme.id] })).body.entries, []);
});

test('读取带版本标记，支持分段和没变就不传', async t => {
  const { root, share, call, content, entry, folders } = await start(t);
  const { version } = await entry('README.md');
  const full = await content('README.md');
  assert.equal(full.headers.get('etag'), `"${version}"`);
  assert.equal(full.headers.get('content-type'), 'application/octet-stream');
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(full.headers.get('cache-control'), 'no-store');
  assert.match(full.headers.get('access-control-expose-headers'), /ETag/u);
  assert.equal(await full.text(), '0123456789');
  for (const [range, status, expected, header] of [
    ['bytes=2-4', 206, '234', 'bytes 2-4/10'],
    ['bytes=7-', 206, '789', 'bytes 7-9/10'],
    ['bytes=-3', 206, '789', 'bytes 7-9/10'],
    ['bytes=5-99', 206, '56789', 'bytes 5-9/10'],
    ['bytes=10-', 416, '', 'bytes */10'],
    ['bytes=0-1,3-4', 200, '0123456789', null],
    ['bytes=-', 200, '0123456789', null]
  ]) {
    const response = await content('README.md', { headers: { range } });
    assert.equal(response.status, status, range);
    assert.equal(await response.text(), expected);
    assert.equal(response.headers.get('content-range'), header);
  }
  assert.equal((await content('README.md', { headers: { 'if-none-match': `"${version}"` } })).status, 304);
  const head = await content('README.md', { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), '10');
  await writeFile(join(root, 'empty.txt'), '');
  assert.equal(await (await content('empty.txt')).text(), '');
  await writeFile(join(root, 'README.md'), 'changed');
  assert.equal((await content('README.md', { headers: { 'if-match': `"${version}"` } })).status, 412);
  assert.equal((await content('src')).status, 400);
  assert.equal((await call('content', { query: { share } })).status, 400);
  folders.set([]);
  assert.equal((await content('README.md')).status, 404);
});

test('写入必须带读到的版本或声明新建，冲突、同名和校验不符都不改动远程内容', async t => {
  const { root, put, entry } = await start(t);
  assert.deepEqual((await put('README.md', 'x')).body, { error: 'version_required' });
  const { version } = await entry('README.md');
  const saved = await put('README.md', 'saved', { 'if-match': `"${version}"` });
  assert.equal(saved.status, 200);
  assert.equal(saved.etag, `"${saved.body.entry.version}"`);
  assert.equal((await put('README.md', 'stale', { 'if-match': `"${version}"` })).status, 412);
  assert.equal((await put('README.md', 'x', { 'if-none-match': '*' })).status, 409);
  const wrong = { 'if-match': saved.etag, 'aiao-content-sha256': '0'.repeat(64) };
  assert.deepEqual((await put('README.md', 'x', wrong)).body, { error: 'checksum' });
  assert.equal((await put('README.md', 'x', { ...wrong, 'aiao-content-sha256': 'no' })).status, 400);
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'saved');
  const created = await put('src/新.txt', '内容', {
    'if-none-match': '*',
    'aiao-content-sha256': createHash('sha256').update('内容').digest('hex')
  });
  assert.equal(created.status, 201);
  assert.equal((await put('.env', 'x', { 'if-none-match': '*' })).status, 403);
  assert.equal((await put('../x', 'x', { 'if-none-match': '*' })).status, 400);
  assert.deepEqual((await readdir(join(root, 'src'))).sort(), ['新.txt']);
});

test('新建、移动、复制、删除、统计和搜索', async t => {
  const { root, share, call, post, entry } = await start(t);
  assert.equal((await post('directories', { path: 'docs' })).status, 201);
  const { version } = await entry('README.md');
  const moved = await post('move', { path: 'README.md', version, to: 'docs/a.md' });
  assert.equal(moved.body.entry.path, 'docs/a.md');
  assert.equal((await post('move', { path: 'docs/a.md', version: 'old', to: 'b.md' })).status, 412);
  const copied = await post('copy', { path: 'docs', to: 'src/docs' });
  assert.equal(copied.status, 201);
  const summary = await (await call('summary', { query: { share, path: 'src' } })).json();
  assert.deepEqual(summary, { items: 2, bytes: 10, locked: false });
  const found = await post('search', { query: 'A.MD' });
  assert.deepEqual(found.body.entries.map(row => row.path).sort(), ['docs/a.md', 'src/docs/a.md']);
  assert.equal((await post('by-ids', { ids: [found.body.entries[0].id] })).body.entries.length, 1);
  assert.equal((await post('delete', { path: 'src' })).status, 204);
  assert.deepEqual(await readdir(root), ['docs']);
});

test('只读的共享由网关拒绝写入', async t => {
  const { root, put, post, entry } = await start(t, { writable: false });
  const { version } = await entry('README.md');
  assert.deepEqual(await put('README.md', 'x', { 'if-match': `"${version}"` }), {
    status: 403,
    etag: null,
    body: { error: 'read_only' }
  });
  assert.equal((await post('delete', { path: 'README.md', version })).status, 403);
  assert.deepEqual((await readdir(root)).sort(), ['README.md', 'src']);
});

test('请求体不是 JSON 对象或太大时拒绝，连接还能继续用', async t => {
  const { call } = await start(t);
  const json = { 'content-type': 'application/json' };
  for (const [headers, body] of [
    [{ 'content-type': 'text/plain' }, '{}'],
    [json, '{'],
    [json, '[]'],
    [json, JSON.stringify({ ids: 'x'.repeat(300 * 1024) })]
  ])
    assert.equal((await call('by-ids', { method: 'POST', headers, body })).status, 400);
  assert.equal((await call('shares')).status, 200);
});

for (const [name, stop, expected] of [
  ['撤销配对', ({ gateway }) => gateway.revoke(), 401],
  ['移除共享', ({ folders }) => folders.set([]), 404],
  ['改成只读', ({ folders, folder }) => folders.set([{ ...folder, writable: false }]), 403]
])
  test(`上传途中${name}，1 秒内中止，原文件不变也不留残件`, async t => {
    const context = await start(t);
    const { root, entry, content } = context;
    const { version } = await entry('README.md');
    const upload = await halfUpload(t, context, 'README.md', { 'If-Match': `"${version}"` });
    await until(async () => (await readdir(root)).length === 3, '上传应当已经开始');
    const started = performance.now();
    await stop(context);
    await upload.ended;
    await until(async () => (await readdir(root)).length === 2, '残件应当清掉');
    assert.ok(performance.now() - started < 1000);
    assert.equal(await readFile(join(root, 'README.md'), 'utf8'), '0123456789');
    const again = await content('README.md', { method: 'PUT', body: 'x', headers: { 'if-match': `"${version}"` } });
    assert.equal(again.status, expected);
  });

test('上传途中桌面断开，原文件不变也不留残件', async t => {
  const context = await start(t);
  const { root } = context;
  const upload = await halfUpload(t, context, 'src/new.bin', { 'If-None-Match': '*' });
  await until(async () => (await readdir(join(root, 'src'))).length === 1, '上传应当已经开始');
  upload.req.destroy();
  await until(async () => (await readdir(join(root, 'src'))).length === 0, '残件应当清掉');
});

test('下载途中移除共享或文件被截短，桌面收到的是中断而不是半份内容', async t => {
  const { root, share, folders, headers, urlOf } = await start(t);
  await writeFile(join(root, 'big.bin'), Buffer.alloc(64 * MiB));
  for (const change of [() => truncate(join(root, 'big.bin'), 32 * MiB), () => folders.set([])]) {
    const response = await fetch(urlOf('content', { share, path: 'big.bin' }), { headers });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    await reader.read();
    await change();
    await assert.rejects(async () => {
      while (!(await reader.read()).done);
    });
  }
});

test('大文件按块传输，两边摘要一致，网关不把整个文件读进内存', async t => {
  const { root, urlOf, headers, share } = await start(t);
  const size = 256 * MiB;
  const source = join(root, '../source.bin');
  const handle = await open(source, 'w');
  const hash = createHash('sha256');
  for (let index = 0; index < 64; index++) {
    const block = randomBytes(size / 64);
    hash.update(block);
    await handle.write(block);
  }
  await handle.close();
  const expected = hash.digest('hex');
  let peak = 0;
  const base = process.memoryUsage().rss;
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss - base)), 10);
  t.after(() => clearInterval(timer));
  const response = await fetch(urlOf('content', { share, path: 'big.bin' }), {
    method: 'PUT',
    headers: { ...headers, 'If-None-Match': '*', 'Aiao-Content-Sha256': expected },
    body: createReadStream(source),
    duplex: 'half'
  });
  assert.equal(response.status, 201);
  const received = createHash('sha256');
  for await (const chunk of (await fetch(urlOf('content', { share, path: 'big.bin' }), { headers })).body)
    received.update(chunk);
  assert.equal(received.digest('hex'), expected);
  /* 客户端也在这个进程里，两头加起来仍远小于文件本身。 */
  assert.ok(peak < size * 0.75, `内存多用了 ${Math.round(peak / MiB)} MiB`);
});

async function socketOf(t, gateway, token) {
  const socket = new WebSocket(gateway.url.replace(/^http/u, 'ws') + '/chat', { origin });
  t.after(() => socket.terminate());
  await once(socket, 'open');
  const events = on(socket, 'message', { signal: AbortSignal.timeout(8000) });
  const send = frame => socket.send(JSON.stringify(frame));
  const read = async () => JSON.parse((await events.next()).value[0]);
  send({ kind: 'auth', token });
  return { send, read, ready: await read() };
}

test('桌面说明在看哪个文件夹，网关只通知那个文件夹变了', async t => {
  const { root, share, gateway, token, folders, folder } = await start(t);
  const { send, read, ready } = await socketOf(t, gateway, token);
  assert.equal(ready.folders, true);
  send({ kind: 'folders_watch', folders: [{ share, path: 'src' }, { share: 1 }] });
  assert.deepEqual(await read(), { kind: 'folders_watching', share, path: 'src' });
  await writeFile(join(root, 'README.md'), 'not watched');
  await writeFile(join(root, 'src/new.ts'), 'new');
  assert.deepEqual(await read(), { kind: 'folders_changed', share, path: 'src' });
  send({ kind: 'folders_watch' });
  send({ kind: 'folders_other' });
  let frame = await read();
  while (frame.kind === 'folders_changed') frame = await read();
  assert.deepEqual(frame, { kind: 'folders_error', error: 'unsupported' });
  folders.set([{ ...folder, writable: false }]);
  assert.deepEqual(await read(), { kind: 'folders_shares', shares: [{ id: share, name: 'project', writable: false }] });
});

test('没有共享能力时，通知通道说明没有启用', async t => {
  const gateway = await startLoopback(origin, { cwd: '.', env: {} });
  t.after(() => gateway.close());
  const response = await fetch(gateway.url + '/pair', {
    method: 'POST',
    headers: { origin, Authorization: `Bearer ${gateway.issue()}` }
  });
  const { send, read, ready } = await socketOf(t, gateway, (await response.json()).token);
  assert.equal(ready.folders, undefined);
  send({ kind: 'folders_watch', folders: [] });
  assert.deepEqual(await read(), { kind: 'folders_error', error: 'disabled' });
});

test('命令行版用环境变量共享；没设就不开，设错时说明是哪一个', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shared-env-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['a', 'b', 'c']) await mkdir(join(root, name));
  assert.equal(await sharedFromEnvironment({}), undefined);
  const shared = await sharedFromEnvironment({
    AIAO_SHARED_FOLDERS: [join(root, 'a'), join(root, 'b')].join(delimiter),
    AIAO_SHARED_FOLDERS_WRITABLE: [join(root, 'b'), join(root, 'c')].join(delimiter)
  });
  assert.deepEqual(
    shared.list().map(({ name, writable }) => [name, writable]),
    [
      ['b', true],
      ['c', true],
      ['a', false]
    ]
  );
  await assert.rejects(sharedFromEnvironment({ AIAO_SHARED_FOLDERS: '/' }), /Cannot share \/: root/u);
  await assert.rejects(sharedFromEnvironment({ AIAO_SHARED_FOLDERS: join(root, 'gone') }), /gone: missing/u);
});
