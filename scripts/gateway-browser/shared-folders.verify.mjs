import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { on, once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'playwright/test';
import WebSocket from 'ws';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { inspectFolder } from '../../apps/gateway/src/core/shared-folders.mjs';
import { createShared } from '../../apps/gateway/src/core/shared.mjs';
import { p95 } from './lan-support.mjs';
import { desktopFixture } from './remote-folders-support.mjs';

/**
 * 共享文件夹的实测（ADESK-US-223）：1 GiB 传输与内存、强行结束网关、十万文件的目录树、变化通知的延迟。
 * 网关在单独的进程里跑，内存和处理器时间只算它自己的。`finder` 在正式构建的 Finder 里看同一棵目录树，
 * `browser` 在 Finder 里传 1 GiB 并看浏览器各进程的内存，这两项要先构建 web。
 * 要约 5 GB 空闲磁盘，不进 CI：
 *   node scripts/gateway-browser/shared-folders.verify.mjs [transfer|browse|finder|browser]   不写就都跑，约 2 分钟
 */
const origin = 'http://127.0.0.1:4411';
const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

async function serve(root) {
  const folders = createShared();
  const folder = await inspectFolder(root);
  folders.set([{ ...folder, writable: true }]);
  const gateway = await startLoopback(origin, { cwd: '.', env: {}, folders });
  process.send({ url: gateway.url, code: gateway.issue(), share: folder.id });
}

async function start(root) {
  const child = fork(fileURLToPath(import.meta.url), ['serve', root]);
  const [{ url, code, share }] = await once(child, 'message');
  const pair = await fetch(url + '/pair', { method: 'POST', headers: { origin, Authorization: `Bearer ${code}` } });
  const { token } = await pair.json();
  const headers = { origin, Authorization: `Bearer ${token}` };
  const urlOf = (name, query) => `${url}/files/v1/${name}?${new URLSearchParams({ share, ...query })}`;
  const list = async path => {
    const entries = [];
    let after;
    do {
      const query = { path, ...(after !== undefined && { after }) };
      const page = await (await fetch(urlOf('entries', query), { headers })).json();
      entries.push(...page.entries);
      after = page.next;
    } while (after !== undefined);
    return entries;
  };
  const usage = () => {
    const [rss, time] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(child.pid)], { encoding: 'utf8' })
      .trim()
      .split(/\s+/u);
    const seconds = time.split(':').reduce((total, part) => total * 60 + Number(part), 0);
    return { rss: Math.round(Number(rss) / 1024), seconds };
  };
  return { child, url, share, token, headers, urlOf, list, usage };
}

/** 边生成边发，测试自己也不把整个文件放进内存。 */
async function* bytes(size, hash) {
  const block = randomBytes(MiB);
  for (let sent = 0; sent < size; sent += block.length) {
    block.writeUInt32LE(sent / block.length);
    const chunk = Buffer.from(block);
    hash.update(chunk);
    yield chunk;
  }
}

async function transfer(root) {
  const gateway = await start(root);
  const before = gateway.usage().rss;
  let peak = before;
  const timer = setInterval(() => (peak = Math.max(peak, gateway.usage().rss)), 200);
  const sent = createHash('sha256');
  let started = performance.now();
  const response = await fetch(gateway.urlOf('content', { path: 'big.bin' }), {
    method: 'PUT',
    headers: { ...gateway.headers, 'If-None-Match': '*' },
    body: ReadableStream.from(bytes(GiB, sent)),
    duplex: 'half'
  });
  assert.equal(response.status, 201);
  const uploadMs = performance.now() - started;
  started = performance.now();
  const received = createHash('sha256');
  const download = await fetch(gateway.urlOf('content', { path: 'big.bin' }), { headers: gateway.headers });
  for await (const chunk of download.body) received.update(chunk);
  const downloadMs = performance.now() - started;
  clearInterval(timer);
  assert.equal(received.digest('hex'), sent.digest('hex'));

  /* 途中取消，再重试。 */
  const cancel = new AbortController();
  const half = fetch(gateway.urlOf('content', { path: 'cancelled.bin' }), {
    method: 'PUT',
    headers: { ...gateway.headers, 'If-None-Match': '*' },
    body: ReadableStream.from(bytes(GiB, createHash('sha256'))),
    duplex: 'half',
    signal: cancel.signal
  });
  setTimeout(() => cancel.abort(), 300);
  await assert.rejects(half);
  await new Promise(resolve => setTimeout(resolve, 500));
  const afterCancel = await readdir(root);
  assert.deepEqual(afterCancel, ['big.bin']);

  /* 写到一半强行结束网关：原文件完整，残件在下次列出时清掉。 */
  const [{ version }] = await gateway.list('');
  const { size, mtimeMs } = await stat(join(root, 'big.bin'));
  const killed = fetch(gateway.urlOf('content', { path: 'big.bin' }), {
    method: 'PUT',
    headers: { ...gateway.headers, 'If-Match': `"${version}"` },
    body: ReadableStream.from(bytes(GiB, createHash('sha256'))),
    duplex: 'half'
  });
  setTimeout(() => gateway.child.kill('SIGKILL'), 300);
  await assert.rejects(killed);
  const after = await stat(join(root, 'big.bin'));
  assert.deepEqual([after.size, after.mtimeMs], [size, mtimeMs]);
  const leftovers = (await readdir(root)).filter(name => name !== 'big.bin').length;
  return {
    size: '1 GiB',
    uploadSeconds: +(uploadMs / 1000).toFixed(1),
    downloadSeconds: +(downloadMs / 1000).toFixed(1),
    gatewayMemoryMiB: { before, peak },
    leftoversAfterCancel: afterCancel.length - 1,
    leftoversAfterKill: leftovers
  };
}

/** 仿 pnpm：包都在 node_modules/.pnpm 里，外层是链接。 */
async function tree(root) {
  const store = join(root, 'node_modules/.pnpm');
  for (let index = 0; index < 1000; index++) {
    const home = join(store, `pkg-${index}@1.0.0/node_modules/pkg-${index}/lib`);
    await mkdir(home, { recursive: true });
    await Promise.all(Array.from({ length: 95 }, (_, file) => writeFile(join(home, `${file}.js`), `${index}`)));
    await symlink(`.pnpm/pkg-${index}@1.0.0/node_modules/pkg-${index}`, join(root, `node_modules/pkg-${index}`));
  }
  await mkdir(join(root, 'src'));
  await Promise.all(Array.from({ length: 5000 }, (_, file) => writeFile(join(root, 'src', `${file}.ts`), `${file}`)));
}

async function browse(root) {
  await tree(root);
  const gateway = await start(root);
  const timed = async path => {
    const started = performance.now();
    const { length } = await gateway.list(path);
    return { entries: length, ms: Math.round(performance.now() - started) };
  };
  const listing = {
    root: await timed(''),
    'node_modules（1,001 条）': await timed('node_modules'),
    经链接进入包: await timed('node_modules/pkg-7/lib'),
    'src（5,000 条）': await timed('src')
  };
  const source = await fetch(gateway.urlOf('content', { path: 'node_modules/pkg-7/lib/3.js' }), gateway);
  assert.equal(await source.text(), '7');

  const socket = new WebSocket(gateway.url.replace(/^http/u, 'ws') + '/chat', { origin });
  await once(socket, 'open');
  const events = on(socket, 'message');
  const until = async kind => {
    for (;;) {
      const frame = JSON.parse((await events.next()).value[0]);
      if (frame.kind === kind) return frame;
    }
  };
  socket.send(JSON.stringify({ kind: 'auth', token: gateway.token }));
  await until('ready');
  const watched = ['', 'src', 'node_modules', 'node_modules/pkg-7/lib'];
  socket.send(
    JSON.stringify({ kind: 'folders_watch', folders: watched.map(path => ({ share: gateway.share, path })) })
  );
  for (const path of watched) assert.ok((await until('folders_watching')).path !== undefined, path);
  await new Promise(resolve => setTimeout(resolve, 1000));

  /* 从写完到收到通知，再到按「标识 + 更新时刻」只取变化的那一条。 */
  const known = new Map((await gateway.list('src')).map(({ id, updatedAt }) => [id, updatedAt]));
  const json = { ...gateway.headers, 'content-type': 'application/json' };
  const post = async (name, body) =>
    (await fetch(gateway.urlOf(name, {}), { method: 'POST', headers: json, body: JSON.stringify(body) })).text();
  const samples = [];
  let metadataBytes = 0;
  let rowBytes = 0;
  for (let index = 0; index < 30; index++) {
    await writeFile(join(root, 'src', `${index}.ts`), `changed ${index}`);
    const started = performance.now();
    let stale = [];
    while (!stale.length) {
      assert.equal((await until('folders_changed')).path, 'src');
      const metadata = await post('metadata', { share: gateway.share, parent: 'src', limit: 10_000 });
      metadataBytes = metadata.length;
      stale = JSON.parse(metadata).rows.filter(({ id, updatedAt }) => !(known.get(id) >= updatedAt));
    }
    const rows = await post('by-ids', { ids: stale.map(({ id }) => id) });
    samples.push(performance.now() - started);
    rowBytes = rows.length;
    const { entries } = JSON.parse(rows);
    assert.deepEqual(
      entries.map(({ path }) => path),
      [`src/${index}.ts`]
    );
    for (const { id, updatedAt } of entries) known.set(id, updatedAt);
  }
  samples.sort((a, b) => a - b);
  const idle = gateway.usage();
  await new Promise(resolve => setTimeout(resolve, 15_000));
  const rest = gateway.usage();
  socket.terminate();
  gateway.child.kill();
  return {
    files: 100_000,
    listing,
    changeToRowMs: { p50: Math.round(samples[14]), p95: Math.round(samples[28]), max: Math.round(samples[29]) },
    transferredPerChange: { metadataBytes, rowBytes },
    watching: {
      folders: watched.length,
      cpuPercent: +(((rest.seconds - idle.seconds) / 15) * 100).toFixed(1),
      memoryMiB: rest.rss
    }
  };
}

/** 从远程写完到 Finder 显示（AC#12），以及大文件夹里只取变化的条目（AC#11、AC#15）。 */
async function finder(root) {
  await tree(root);
  const cleanup = [];
  try {
    const folders = createShared();
    folders.set([{ ...(await inspectFolder(root)), writable: true }]);
    const { page, finder, item, openShare, errors } = await desktopFixture(
      { after: task => cleanup.unshift(task) },
      { folders }
    );
    const rows = [];
    let contents = 0;
    page.on('request', request => {
      if (request.url().endsWith('/by-ids')) rows.push(request.postDataJSON().ids.length);
      if (request.url().includes('/files/v1/content')) contents++;
    });
    await openShare(basename(root));
    const status = finder.locator('[data-status]');
    const open = async (name, count) => {
      const started = performance.now();
      await item(name).dblclick();
      await expect(status).toContainText(`${count} items`, { timeout: 30_000 });
      return Math.round(performance.now() - started);
    };
    const home = () => finder.locator('[data-path] [data-i="1"]').click();
    const opened = { 'node_modules（1,000 条）': await open('node_modules', 1000) };
    await item('pkg-0').dblclick();
    opened['经链接进入包（95 条）'] = await open('lib', 95);
    /* 不再看着的文件夹：离开后在远程改，回来时内容仍正确。 */
    await home();
    await expect(item('src')).toBeVisible();
    await writeFile(join(root, 'node_modules/pkg-0/lib/0.js'), 'x'.repeat(4321));
    opened['src（5,000 条）'] = await open('src', 5000);

    await finder.locator('[data-view="list"]').click();
    rows.length = 0;
    await writeFile(join(root, 'src/0.ts'), 'changed');
    await writeFile(join(root, 'src/00-new.ts'), '');
    await rm(join(root, 'src/1.ts'));
    await expect(item('00-new.ts')).toBeVisible();
    await expect(item('1.ts')).toHaveCount(0);
    await expect(item('0.ts')).toContainText('7 bytes');
    const refetched = rows.reduce((sum, count) => sum + count, 0);

    const samples = [];
    for (let index = 0; index < 30; index++) {
      const size = 100 + index;
      const shown = item('0.ts').evaluate(
        (row, text) =>
          new Promise(resolve => {
            const check = () => row.textContent.includes(text) && resolve(Date.now());
            new MutationObserver(check).observe(row, { subtree: true, childList: true, characterData: true });
          }),
        `${size} bytes`
      );
      await writeFile(join(root, 'src/0.ts'), 'x'.repeat(size));
      const written = Date.now();
      samples.push((await shown) - written);
    }
    await home();
    await item('node_modules').dblclick();
    await item('pkg-0').dblclick();
    await item('lib').dblclick();
    await finder.locator('[data-view="list"]').click();
    await expect(item('0.js')).toContainText('4 KB');
    assert.equal(contents, 0);
    assert.deepEqual(errors, []);
    const sorted = samples.toSorted((a, b) => a - b);
    return {
      browser: page.context().browser().version(),
      openedMs: opened,
      changedEntries: 3,
      refetchedEntries: refetched,
      contentRequests: contents,
      changeToDisplayMs: { p50: sorted[14], p95: p95(samples), max: sorted[29], samples }
    };
  } finally {
    for (const task of cleanup) await task();
  }
}

const sha256 = async file => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};

/** 一个进程和它的全部子进程的常驻内存之和（MiB）。 */
function memoryOf(marker) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 64 * MiB })
    .trim()
    .split('\n')
    .map(line => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u.exec(line))
    .filter(Boolean)
    .map(([, pid, parent, rss, command]) => ({ pid, parent, rss: Number(rss) / 1024, command }));
  const found = new Set(rows.filter(({ command }) => command.includes(marker)).map(({ pid }) => pid));
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const { pid, parent } of rows) if (found.has(parent)) found.add(pid);
  }
  return Math.round(rows.reduce((sum, { pid, rss }) => sum + (found.has(pid) ? rss : 0), 0));
}

/** 在 Finder 里把 1 GiB 传进共享，再用「下载文件」取回来（AC#9）。 */
async function browser(root) {
  const cleanup = [];
  try {
    const shared = join(root, 'Shared');
    const profile = join(root, 'profile');
    await mkdir(shared);
    const source = join(root, 'big.bin');
    const sent = createHash('sha256');
    await writeFile(source, bytes(GiB, sent));
    const folders = createShared();
    folders.set([{ ...(await inspectFolder(shared)), writable: true }]);
    const { page, finder, item, menu, openShare, errors } = await desktopFixture(
      { after: task => cleanup.unshift(task) },
      { folders, profile }
    );
    await openShare('Shared');
    const measured = async work => {
      const before = memoryOf(profile);
      let peak = before;
      const timer = setInterval(() => (peak = Math.max(peak, memoryOf(profile))), 200);
      const started = performance.now();
      await work();
      const seconds = +((performance.now() - started) / 1000).toFixed(1);
      clearInterval(timer);
      return { seconds, memoryMiB: { before, peak } };
    };
    const transfer = finder.locator('[data-remote-transfer]');
    const upload = await measured(async () => {
      await finder.locator('input[type="file"]').setInputFiles(source);
      await expect(item('big.bin')).toBeVisible({ timeout: 60_000 });
      await expect(transfer).toHaveCount(0, { timeout: 60_000 });
    });
    const expected = sent.digest('hex');
    assert.equal(await sha256(join(shared, 'big.bin')), expected);
    let saved;
    const download = await measured(async () => {
      await item('big.bin').click({ button: 'right' });
      const finished = page.waitForEvent('download', { timeout: 60_000 });
      await menu('Download File').click();
      await expect(transfer.getByRole('progressbar')).toHaveJSProperty('max', GiB);
      saved = await (await finished).path();
    });
    await expect(transfer).toHaveCount(0);
    assert.equal(await sha256(saved), expected);
    assert.deepEqual(errors, []);
    return { size: '1 GiB', upload, download };
  } finally {
    for (const task of cleanup) await task();
  }
}

async function main(only) {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shared-verify-')));
  try {
    const machine = `${cpus()[0].model}，${Math.round(totalmem() / GiB)} GB，${process.platform} ${release()}`;
    const result = { date: new Date().toISOString(), machine, node: process.version };
    for (const [name, run] of Object.entries({ transfer, browse, finder, browser })) {
      if (only && only !== name) continue;
      const root = join(temporary, name);
      await mkdir(root);
      result[name] = await run(root);
      await rm(root, { recursive: true });
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

await (process.argv[2] === 'serve' ? serve(process.argv[3]) : main(process.argv[2]));
