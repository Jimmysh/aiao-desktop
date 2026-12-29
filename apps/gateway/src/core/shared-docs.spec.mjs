import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { startLoopback } from './loopback.mjs';
import { inspectFolder } from './shared-folders.mjs';
import { createShared } from './shared.mjs';

/** 接口说明里的命令要能照做成功（ADESK-US-223 AC#10）：把文档里的 sh 代码块按顺序原样执行。 */
test('接口说明里的命令照做成功：配对、列出、写入、读取和处理冲突', async t => {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shared-docs-')));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const root = join(temporary, 'app');
  await mkdir(root);
  const folders = createShared();
  folders.set([{ ...(await inspectFolder(root)), writable: true }]);
  const gateway = await startLoopback('http://127.0.0.1:4411', { cwd: '.', env: {}, folders });
  t.after(() => gateway.close());

  const document = await readFile(new URL('../../SHARED-FOLDERS.md', import.meta.url), 'utf8');
  const blocks = [...document.matchAll(/^```sh\n(.*?)^```$/gmsu)].map(match => match[1]);
  assert.equal(blocks.length, 4);
  const { stdout } = await promisify(execFile)('/bin/sh', ['-euc', blocks.join('\n')], {
    env: { PATH: process.env.PATH, TMPDIR: temporary, PORT: new URL(gateway.url).port, CODE: gateway.issue() },
    timeout: 30_000
  });
  assert.match(stdout, /"name":"app","writable":true/u);
  assert.match(stdout, /201\n200\nhello again\n412\n\{"error":"conflict"\}$/u);
  assert.deepEqual(await readdir(root), ['hello.txt']);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'hello again\n');
});
