import assert from 'node:assert/strict';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { reasonOf, sharedFiles } from './shared-files.mjs';
import { forbiddenFolder, inspectFolder, sharedFolders } from './shared-folders.mjs';
import { lockedName, newName, TEMPORARY } from './shared-names.mjs';

async function temporary(t, name = 'aiao-shared-') {
  const root = await realpath(await mkdtemp(join(tmpdir(), name)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function shared(t, { writable = true } = {}) {
  const outside = await temporary(t);
  const root = join(outside, 'project');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), '# readme\n');
  await writeFile(join(root, 'src/token.ts'), 'export const token = 1;\n');
  const folders = sharedFolders();
  const folder = await inspectFolder(root);
  folders.set([{ ...folder, writable }]);
  return { root, outside, folders, folder, share: folder.id, files: sharedFiles(folders) };
}

const fails = (work, code) => assert.rejects(work, error => assert.equal(reasonOf(error), code) ?? true);
const names = page => page.entries.map(entry => entry.name);

async function save(files, share, path, version, ...chunks) {
  const file = await files.writeFile(share, path, version);
  try {
    for (const chunk of chunks) await file.write(chunk);
    return await file.commit();
  } finally {
    await file.discard();
  }
}

test('只锁真正放凭据的名字，字样相近的源码照常使用', () => {
  for (const name of ['.git', '.SSH', '.env', '.env.local', 'id_ed25519', 'server.pem', 'credentials.json', '.npmrc'])
    assert.equal(lockedName(name), true, name);
  for (const name of [
    'token.ts',
    'password-form.tsx',
    '.env.example',
    'id_rsa.pub',
    '.gitignore',
    'keys.ts',
    '密钥.md'
  ])
    assert.equal(lockedName(name), false, name);
  for (const name of ['报告 1.txt', '.eslintrc', 'a'.repeat(255)]) assert.equal(newName(name), true, name);
  for (const name of [
    '',
    '.',
    '..',
    'a/b',
    'a\\b',
    'a\0b',
    'a\nb',
    'NUL.txt',
    '.env',
    `${TEMPORARY}x`,
    '长'.repeat(86),
    3
  ])
    assert.equal(newName(name), false, String(name));
});

test('磁盘根目录、主目录和它的上级、资源库、系统目录与凭据文件夹不能共享', async t => {
  const home = await temporary(t);
  for (const [path, reason] of [
    ['/', 'root'],
    ['/Volumes', 'root'],
    [home, 'home'],
    [join(home, '..'), 'home'],
    [join(home, 'Library/Mail'), 'library'],
    [join(home, '.ssh'), 'locked'],
    [join(home, 'work/.git/hooks'), 'locked'],
    [process.platform === 'win32' ? process.env.SystemRoot : '/usr/local', 'system'],
    [join(home, 'work'), null]
  ])
    assert.equal(forbiddenFolder(path, home), reason, path);

  await mkdir(join(home, 'work'));
  await writeFile(join(home, 'note.txt'), '');
  const found = await inspectFolder(join(home, 'work'), home);
  assert.match(found.id, /^[\da-f]{16}$/u);
  assert.equal(found.name, 'work');
  assert.equal((await inspectFolder(join(home, 'work'), home)).id, found.id, '标识只由位置决定');
  await fails(inspectFolder('work', home), 'invalid');
  await fails(inspectFolder(join(home, 'gone'), home), 'missing');
  await fails(inspectFolder(join(home, 'note.txt'), home), 'not_directory');
  /* 链接指向主目录时，按真实位置拒绝。 */
  await symlink(home, join(home, 'work/link'));
  await assert.rejects(inspectFolder(join(home, 'work/link'), home), { code: 'forbidden', reason: 'home' });
});

test('没有读取权限的文件夹在共享时就说明，不当成空文件夹', { skip: process.getuid?.() === 0 }, async t => {
  const root = await temporary(t);
  await mkdir(join(root, 'private'), { mode: 0o000 });
  await fails(inspectFolder(join(root, 'private')), 'permission');
});

test('共享清单不带远程路径，重名自动加序号；移除和改只读会中止正在进行的读写', async t => {
  const root = await temporary(t);
  await mkdir(join(root, 'a/docs'), { recursive: true });
  await mkdir(join(root, 'b/Docs'), { recursive: true });
  const [first, second] = [await inspectFolder(join(root, 'a/docs')), await inspectFolder(join(root, 'b/Docs'))];
  const folders = sharedFolders();
  let changes = 0;
  const unsubscribe = folders.subscribe(() => changes++);
  folders.set([{ ...first, writable: true }, second, first]);
  assert.deepEqual(folders.list(), [
    { id: first.id, name: 'docs', writable: true },
    { id: second.id, name: 'Docs 2', writable: false }
  ]);

  const before = folders.get(first.id);
  folders.set([{ ...first, writable: true }, second]);
  assert.equal(before.locked.signal.aborted, false, '没变的文件夹不受影响');
  folders.set([{ ...first, writable: false }, second]);
  assert.equal(before.locked.signal.aborted, true);
  assert.equal(before.removed.signal.aborted, false, '改成只读时仍可以读');
  folders.set([second]);
  assert.equal(before.removed.signal.aborted, true);
  assert.equal(folders.get(first.id), undefined);
  unsubscribe();
  folders.set([]);
  assert.equal(changes, 4);
});

test('只列打开的这一层，条目写明大小、版本和标识，读不到的写明原因', async t => {
  const { root, outside, files, share } = await shared(t);
  await writeFile(join(outside, 'private.txt'), 'private');
  await mkdir(join(root, '.git'));
  await writeFile(join(root, '.env'), 'TOKEN=1');
  await writeFile(join(root, 'talk.key'), 'PK\x03\x04keynote');
  await writeFile(join(root, 'server.key'), '-----BEGIN PRIVATE KEY-----');
  await symlink('README.md', join(root, 'link-inside'));
  await symlink(join(outside, 'private.txt'), join(root, 'link-outside'));
  await symlink('.git', join(root, 'link-git'));
  await symlink('server.key', join(root, 'link-key'));
  await symlink('nowhere', join(root, 'link-broken'));

  const page = await files.list(share, '');
  const rows = Object.fromEntries(page.entries.map(entry => [entry.name, entry]));
  assert.equal(rows.src.kind, 'directory');
  assert.equal(rows['README.md'].size, 9);
  assert.match(rows['README.md'].id, /^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u);
  assert.equal(rows['link-inside'].size, 9);
  assert.equal(rows['link-inside'].link, true);
  const blocked = Object.fromEntries(page.entries.filter(row => row.blocked).map(row => [row.name, row.blocked]));
  assert.deepEqual(blocked, {
    '.env': 'locked',
    '.git': 'locked',
    'link-broken': 'missing',
    'link-git': 'locked',
    'link-key': 'locked',
    'link-outside': 'outside',
    'server.key': 'locked'
  });
  assert.equal(rows['.env'].size, 0, '锁定的条目不透露大小');
  assert.ok(!JSON.stringify(page).includes(outside), '返回内容里没有远程电脑上的绝对路径');
  assert.deepEqual(names(await files.list(share, 'src')), ['token.ts']);
});

test('翻页不重复也不漏，写到一半的临时文件不出现', async t => {
  const { root, files, share } = await shared(t);
  for (let index = 0; index < 7; index++) await writeFile(join(root, 'src', `${index}.txt`), '');
  await writeFile(join(root, 'src', `${TEMPORARY}half`), 'half');
  const seen = [];
  let after;
  do {
    const page = await files.list(share, 'src', { after, limit: 3 });
    seen.push(...names(page));
    after = page.next;
  } while (after);
  assert.deepEqual(seen, ['0.txt', '1.txt', '2.txt', '3.txt', '4.txt', '5.txt', '6.txt', 'token.ts']);
  assert.deepEqual(names(await files.list(share, 'src', { after: 'zzz' })), []);
});

test('上次被强行结束留下的残件在列出时清掉，刚写过的和名字不合规的不动', async t => {
  const { root, files, folders, folder, share } = await shared(t);
  const leftover = `${TEMPORARY}11111111-2222-3333-4444-555555555555`;
  const fresh = `${TEMPORARY}11111111-2222-3333-4444-666666666666`;
  const foreign = `${TEMPORARY}notes`;
  const old = new Date(Date.now() - 10 * 60_000);
  for (const name of [leftover, fresh, foreign]) await writeFile(join(root, 'src', name), 'half');
  for (const name of [leftover, foreign]) await utimes(join(root, 'src', name), old, old);
  folders.set([{ ...folder, writable: false }]);
  await files.list(share, 'src');
  assert.ok((await readdir(join(root, 'src'))).includes(leftover), '只读的共享什么都不改');
  folders.set([{ ...folder, writable: true }]);
  await files.list(share, 'src');
  assert.deepEqual((await readdir(join(root, 'src'))).sort(), [foreign, fresh, 'token.ts'].sort());
});

test('越界、锁定和特殊文件都拒绝，原因可以区分', async t => {
  const { root, outside, files, share } = await shared(t);
  await writeFile(join(outside, 'private.txt'), 'private');
  await mkdir(join(root, '.git'));
  await writeFile(join(root, '.git/config'), '');
  await symlink(outside, join(root, 'escape'));
  await symlink('.git', join(root, 'repo'));
  for (const [path, code] of [
    ['../private.txt', 'invalid'],
    ['/etc/hosts', 'invalid'],
    ['src//token.ts', 'invalid'],
    ['src/./token.ts', 'invalid'],
    ['a\0b', 'invalid'],
    ['x'.repeat(5000), 'invalid'],
    [undefined, 'invalid'],
    ['escape/private.txt', 'outside'],
    ['.git/config', 'locked'],
    ['repo/config', 'locked'],
    ['src', 'is_directory'],
    ['gone.txt', 'missing'],
    ['README.md/x', 'missing']
  ]) {
    await fails(files.openFile(share, path), code);
    if (path !== 'src') await fails(files.writeFile(share, path, 'version'), code);
  }
  await fails(files.list(share, 'README.md'), 'not_directory');
  await fails(files.list('0'.repeat(16), ''), 'missing');
  await fails(files.makeDirectory(share, 'escape/new'), 'outside');
  await fails(files.makeDirectory(share, '.ssh'), 'locked');
  await fails(files.writeFile(share, 'escape/new.txt', null), 'outside');
  await fails(files.writeFile(share, '', null), 'invalid');
  assert.deepEqual((await readdir(outside)).sort(), ['private.txt', 'project']);
});

test('只读的共享能看能读，任何改动都拒绝', async t => {
  const { root, files, share } = await shared(t, { writable: false });
  const { version } = await files.entry(share, 'README.md');
  const { handle } = await files.openFile(share, 'README.md');
  await handle.close();
  await fails(files.writeFile(share, 'README.md', version), 'read_only');
  await fails(files.writeFile(share, 'new.txt', null), 'read_only');
  await fails(files.makeDirectory(share, 'new'), 'read_only');
  await fails(files.move(share, 'README.md', version, 'b.md'), 'read_only');
  await fails(files.copy(share, 'README.md', version, 'b.md'), 'read_only');
  await fails(files.remove(share, 'README.md', version), 'read_only');
  assert.deepEqual((await readdir(root)).sort(), ['README.md', 'src']);
});

test('写入核对版本，保留权限位，不影响另一处硬链接，也不留临时文件', async t => {
  const { root, outside, files, share } = await shared(t);
  await writeFile(join(root, 'run.sh'), 'old', { mode: 0o755 });
  await chmod(join(root, 'run.sh'), 0o755);
  await link(join(root, 'run.sh'), join(outside, 'store.sh'));
  const before = await files.entry(share, 'run.sh');
  const after = await save(files, share, 'run.sh', before.version, 'new ', 'content');
  assert.equal(await readFile(join(root, 'run.sh'), 'utf8'), 'new content');
  assert.equal((await stat(join(root, 'run.sh'))).mode & 0o777, 0o755);
  assert.equal(await readFile(join(outside, 'store.sh'), 'utf8'), 'old');
  assert.notEqual(after.version, before.version);
  await fails(save(files, share, 'run.sh', before.version, 'stale'), 'conflict');

  /* 开始写之后远程又被改过：换上去之前再核对一次。 */
  const file = await files.writeFile(share, 'run.sh', after.version);
  await file.write('mine');
  await writeFile(join(root, 'run.sh'), 'theirs');
  await fails(file.commit(), 'conflict');
  await file.discard();
  assert.equal(await readFile(join(root, 'run.sh'), 'utf8'), 'theirs');

  const created = await save(files, share, 'src/报告.txt', null, 'hello');
  assert.equal(created.size, 5);
  assert.equal((await stat(join(root, 'src/报告.txt'))).mode & 0o777, 0o644);
  await fails(files.writeFile(share, 'src/报告.txt', null), 'exists');
  const late = await files.writeFile(share, 'src/late.txt', null);
  await late.write('mine');
  await writeFile(join(root, 'src/late.txt'), 'theirs');
  await fails(late.commit(), 'exists');
  await late.discard();
  assert.equal(await readFile(join(root, 'src/late.txt'), 'utf8'), 'theirs');
  for (const folder of [root, join(root, 'src')])
    assert.ok(!(await readdir(folder)).some(name => name.startsWith(TEMPORARY)));
});

test('经链接写入时改的是链接指向的文件，链接本身还在', async t => {
  const { root, files, share } = await shared(t);
  await symlink('../README.md', join(root, 'src/readme'));
  const { version } = await files.entry(share, 'src/readme');
  await save(files, share, 'src/readme', version, 'via link');
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'via link');
  assert.equal((await lstat(join(root, 'src/readme'))).isSymbolicLink(), true);
});

test('写入途中改成只读，换上去之前就拒绝', async t => {
  const { root, files, folders, folder, share } = await shared(t);
  const { version } = await files.entry(share, 'README.md');
  const file = await files.writeFile(share, 'README.md', version);
  await file.write('late');
  folders.set([{ ...folder, writable: false }]);
  assert.equal(file.signal.aborted, true);
  await fails(file.commit(), 'read_only');
  await file.discard();
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), '# readme\n');
});

test('保留旧修改时间的覆盖、换成同名的另一个文件夹，都认得出来', async t => {
  const { root, files, share } = await shared(t);
  const path = join(root, 'README.md');
  const info = await stat(path);
  const before = await files.entry(share, 'README.md');
  await new Promise(resolve => setTimeout(resolve, 5));
  await writeFile(path, '# README\n');
  await utimes(path, info.atime, new Date(info.mtimeMs - 86_400_000));
  const after = await files.entry(share, 'README.md');
  assert.equal(after.size, before.size);
  assert.ok(after.modified < before.modified);
  assert.ok(after.updatedAt > before.updatedAt, '更新时刻不随修改时间倒退');
  assert.notEqual(after.version, before.version);

  await mkdir(join(root, 'other'));
  await writeFile(join(root, 'other/token.ts'), 'older content');
  const old = await files.entry(share, 'src/token.ts');
  await rm(join(root, 'src'), { recursive: true });
  await rename(join(root, 'other'), join(root, 'src'));
  assert.notEqual((await files.entry(share, 'src/token.ts')).id, old.id);
});

test('新建、改名、移动、复制和删除都不覆盖，只改大小写也可以', async t => {
  const { root, files, share } = await shared(t);
  assert.equal((await files.makeDirectory(share, 'docs')).kind, 'directory');
  await fails(files.makeDirectory(share, 'docs'), 'exists');
  await fails(files.makeDirectory(share, 'none/docs'), 'missing');
  await fails(files.makeDirectory(share, undefined), 'invalid');

  const readme = await files.entry(share, 'README.md');
  await fails(files.move(share, 'README.md', 'old', 'docs/a.md'), 'conflict');
  await fails(files.move(share, 'README.md', readme.version, 'src'), 'exists');
  await fails(files.move(share, 'README.md', readme.version, '.env'), 'locked');
  await fails(files.move(share, 'README.md', readme.version, ''), 'invalid');
  await fails(files.move(share, '', readme.version, 'x'), 'invalid');
  const moved = await files.move(share, 'README.md', readme.version, 'docs/readme.md');
  assert.equal(moved.path, 'docs/readme.md');
  const cased = await files.move(share, 'docs/readme.md', moved.version, 'docs/README.md');
  assert.deepEqual(await readdir(join(root, 'docs')), ['README.md']);

  await fails(files.move(share, 'docs', undefined, 'docs/inner'), 'invalid');
  await files.copy(share, 'docs/README.md', cased.version, 'docs/copy.md');
  await fails(files.copy(share, 'docs/README.md', cased.version, 'docs/copy.md'), 'exists');
  await chmod(join(root, 'docs/copy.md'), 0o755);
  await symlink('copy.md', join(root, 'docs/link'));
  await files.copy(share, 'docs', undefined, 'src/docs');
  assert.equal(await readFile(join(root, 'src/docs/copy.md'), 'utf8'), '# readme\n');
  assert.equal((await stat(join(root, 'src/docs/copy.md'))).mode & 0o777, 0o755);
  assert.equal((await lstat(join(root, 'src/docs/link'))).isSymbolicLink(), true);
  const cancelled = AbortSignal.abort();
  await fails(files.copy(share, 'docs', undefined, 'docs2', cancelled), 'cancelled');
  await fails(files.copy(share, 'docs', undefined, 'docs/self'), 'invalid');

  const linked = await files.entry(share, 'docs/link');
  await files.copy(share, 'docs/link', linked.version, 'docs/link2');
  await files.remove(share, 'docs/link', linked.version);
  assert.deepEqual((await readdir(join(root, 'docs'))).sort(), ['README.md', 'copy.md', 'link2']);
  assert.deepEqual(await files.summary(share, 'docs/copy.md'), { items: 1, bytes: 9, locked: false });
  assert.deepEqual(await files.summary(share, 'docs'), { items: 3, bytes: 18, locked: false });
  await files.move(share, 'docs', undefined, 'src/papers');
  await files.remove(share, 'src', undefined);
  assert.deepEqual(await readdir(root), []);
});

test('含锁定内容的文件夹可以移动，不能删除或复制', async t => {
  const { root, files, share } = await shared(t);
  await mkdir(join(root, 'src/.git'));
  await writeFile(join(root, 'src/.git/config'), '[core]');
  assert.deepEqual(await files.summary(share, 'src'), { items: 2, bytes: 24, locked: true });
  await fails(files.remove(share, 'src', undefined), 'locked');
  await fails(files.copy(share, 'src', undefined, 'copy'), 'locked');
  await fails(files.remove(share, 'src/.git', undefined), 'locked');
  assert.deepEqual((await readdir(root)).sort(), ['README.md', 'src']);
  await files.move(share, 'src', undefined, 'app');
  assert.equal(await readFile(join(root, 'app/.git/config'), 'utf8'), '[core]');
  await writeFile(join(root, '.env'), 'TOKEN=1');
  const locked = await files.entry(share, 'app').then(() => files.list(share, ''));
  assert.equal(locked.entries.find(({ name }) => name === '.env').blocked, 'locked');
});

test('按名字查找子文件夹里的条目，不进锁定的文件夹，到上限说明结果不完整', async t => {
  const { root, files, share } = await shared(t);
  await mkdir(join(root, 'src/deep/.git'), { recursive: true });
  await writeFile(join(root, 'src/deep/Token-2.ts'), '');
  await writeFile(join(root, 'src/deep/.git/token'), '');
  const found = await files.search(share, '', ' token ');
  assert.deepEqual(found.entries.map(entry => [entry.path, entry.parent]).sort(), [
    ['src/deep/Token-2.ts', 'src/deep'],
    ['src/token.ts', 'src']
  ]);
  assert.equal(found.partial, false);
  assert.deepEqual(names(await files.search(share, 'src/deep', 'token')), ['Token-2.ts']);
  assert.equal((await files.search(share, '', 'token', { limit: 1 })).partial, true);
  await fails(files.search(share, '', '  '), 'invalid');
  await fails(files.search(share, '', 'x', { signal: AbortSignal.abort() }), 'cancelled');
});

test('查找和统计跳过打不开的子文件夹，删除则拒绝', { skip: process.getuid?.() === 0 }, async t => {
  const { root, files, share } = await shared(t);
  await mkdir(join(root, 'src/private'), { mode: 0o000 });
  assert.deepEqual(names(await files.search(share, '', 'token')), ['token.ts']);
  assert.equal((await files.summary(share, 'src')).items, 2);
  await fails(files.remove(share, 'src', undefined), 'permission');
  assert.ok((await readdir(join(root, 'src'))).includes('token.ts'));
});

test('文件清单按时停下并说明不完整；请求取消时不再继续', async t => {
  const { files, share } = await shared(t);
  const late = await files.inventory(share, '', { limit: 10, timeoutMs: -1 });
  assert.deepEqual([late.files, late.partial], [[], true]);
  await fails(files.inventory(share, '', { limit: 10, signal: AbortSignal.abort() }), 'cancelled');
});

test('系统错误换成固定的原因码，说不清的不带出细节', () => {
  assert.equal(reasonOf(Object.assign(new Error('/Users/me/x'), { code: 'ENOSPC' })), 'full');
  assert.equal(reasonOf(Object.assign(new Error(), { code: 'EIO' })), 'unavailable');
  assert.equal(reasonOf(new Error('/Users/me/x')), 'unavailable');
  assert.equal(reasonOf(undefined), 'unavailable');
});
