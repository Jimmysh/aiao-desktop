import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sharedFiles } from './shared-files.mjs';
import { inspectFolder, sharedFolders } from './shared-folders.mjs';
import { sharedWatch } from './shared-watch.mjs';

async function start(t, options) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shared-watch-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'));
  const folders = sharedFolders();
  const folder = await inspectFolder(root);
  folders.set([folder]);
  const frames = [];
  const channel = sharedWatch({ folders, files: sharedFiles(folders) }, frame => frames.push(frame), options);
  t.after(() => channel.close());
  const count = (kind, path) => frames.filter(frame => frame.kind === kind && frame.path === path).length;
  async function until(check) {
    const deadline = Date.now() + 3000;
    while (!check()) {
      assert.ok(Date.now() < deadline, JSON.stringify(frames));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  const watch = (...paths) =>
    channel.command({ kind: 'folders_watch', folders: paths.map(path => ({ share: folder.id, path })) });
  return { root, channel, frames, count, until, watch };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('连续写入合并成少数几次通知，停止查看后不再通知', async t => {
  const { root, count, until, watch } = await start(t, { settleMs: 50, pollMs: 60_000 });
  watch('src');
  await until(() => count('folders_watching', 'src') === 1);
  /* 建好监听之前刚发生的变化也可能到达，先等它们过去。 */
  await pause(150);
  const before = count('folders_changed', 'src');
  for (let index = 0; index < 20; index++) await writeFile(join(root, 'src', `${index}.txt`), '');
  await until(() => count('folders_changed', 'src') > before);
  await pause(150);
  assert.ok(count('folders_changed', 'src') - before <= 4);
  watch();
  const stopped = count('folders_changed', 'src');
  await writeFile(join(root, 'src/late.txt'), '');
  await pause(150);
  assert.equal(count('folders_changed', 'src'), stopped);
});

test('系统监听没有报告的变化由定时核对补上：文件夹被换掉、删除和重新出现', async t => {
  const { root, count, until, watch } = await start(t, { settleMs: 60_000, pollMs: 20 });
  watch('src');
  await until(() => count('folders_watching', 'src') === 1);
  await pause(60);
  for (const change of [
    () => writeFile(join(root, 'src/a.txt'), 'a'),
    () => rename(join(root, 'src'), join(root, 'gone')),
    () => rename(join(root, 'gone'), join(root, 'src'))
  ]) {
    const before = count('folders_changed', 'src');
    await change();
    await until(() => count('folders_changed', 'src') > before);
  }
});

test('还不存在的文件夹也能看，出现后通知；同时看的数量有上限', async t => {
  const { root, count, until, watch, frames } = await start(t, { settleMs: 10, pollMs: 20 });
  watch('later');
  await until(() => count('folders_watching', 'later') === 1);
  await pause(60);
  await mkdir(join(root, 'later'));
  await until(() => count('folders_changed', 'later') > 0);
  watch(...Array.from({ length: 80 }, (_, index) => `missing-${index}`));
  await pause(200);
  assert.equal(new Set(frames.filter(frame => frame.path?.startsWith('missing-')).map(frame => frame.path)).size, 64);
});
