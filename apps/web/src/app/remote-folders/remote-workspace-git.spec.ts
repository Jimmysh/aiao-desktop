import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RemoteFolderError } from './remote-folder-client';
import type { GitChange, GitPatch, GitState } from './remote-git';
import { RemoteWorkspaceGit, patchTexts } from './remote-workspace-git';

const state = (changes: readonly GitChange[], extra: Partial<GitState> = {}): GitState => ({
  repository: { path: '', branch: 'main' },
  head: 'a1b2c3d4e5',
  branch: 'main',
  upstream: null,
  ahead: 0,
  behind: 0,
  remote: 'origin',
  unfinished: false,
  staged: 'mark',
  changes,
  total: changes.length,
  ...extra
});
const CHANGES: readonly GitChange[] = [
  { path: 'README.md', index: 'M', worktree: '.', version: 'v1' },
  { path: 'src/.env', index: '.', worktree: '?', blocked: 'locked' },
  { path: 'src/lib/', index: '.', worktree: '?', blocked: 'repository' },
  { path: 'src/main.ts', index: '.', worktree: 'M', version: 'v2' },
  { path: 'src/new.ts', from: 'old.ts', index: 'R', worktree: '.', version: 'v3' }
];

const remote = {
  status: vi.fn(async () => state(CHANGES)),
  stage: vi.fn<(files: readonly string[]) => Promise<GitState>>(async () => state(CHANGES)),
  unstage: vi.fn<(files: readonly string[]) => Promise<GitState>>(async () => state(CHANGES)),
  discard: vi.fn<(change: GitChange) => Promise<GitState>>(async () => state([])),
  commit: vi.fn<(message: string, staged: string) => Promise<GitState>>(async () => state([], { head: 'new-head' })),
  diff: vi.fn(async (): Promise<GitPatch> => ({ patch: '', binary: false, sizes: [null, null] })),
  log: vi.fn(async () => ({ commits: [{ id: 'a1', author: '', email: '', date: '', subject: 'first' }], more: false }))
};
const bytes = (text: string) => new TextEncoder().encode(text);
const held = new Map([['main.ts', { version: 'v2', bytes: bytes('now\n') }]]);
const open = (folder = '') =>
  new RemoteWorkspaceGit(
    remote as never,
    folder,
    path => held.get(path),
    () => new Error('outside')
  );
const problem = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: unknown) => (error as RemoteFolderError).problem
  );

beforeEach(() => void vi.clearAllMocks());

describe('从补丁还原两边的内容', () => {
  const HEAD = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n';

  it('改动、增加、删除，和末尾有没有换行', () => {
    expect(patchTexts(`${HEAD}@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n`)).toEqual({
      base: 'one\ntwo\nthree\n',
      modified: 'one\nTWO\nthree\n'
    });
    expect(patchTexts(`${HEAD}@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n`)).toEqual({
      base: 'a',
      modified: 'a\n'
    });
    expect(patchTexts(`${HEAD}@@ -1 +1 @@\n one\n\\ No newline at end of file\n`)).toEqual({
      base: 'one',
      modified: 'one'
    });
    expect(patchTexts(`${HEAD}@@ -0,0 +1,2 @@\n+x\r\n+\n`)).toEqual({ base: '', modified: 'x\r\n\n' });
  });

  it('没有内容的补丁', () => {
    expect(patchTexts('')).toBeNull();
    expect(patchTexts('diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n')).toBeNull();
  });
});

describe('打开仓库里的一个子文件夹', () => {
  it('只列出里面的改动，路径相对于它；不带远端，编辑器就不会显示推送', async () => {
    expect(await open('src').status()).toEqual({
      head: 'a1b2c3d4e5',
      branch: 'main',
      entries: [
        { path: '.env', index: '?', worktree: '?' },
        { path: 'lib', index: '?', worktree: '?' },
        { path: 'main.ts', index: ' ', worktree: 'M' },
        { path: 'new.ts', originalPath: 'old.ts', index: 'R', worktree: ' ' }
      ]
    });
  });

  it('没有分支名时显示提交的前几位', async () => {
    remote.status.mockResolvedValueOnce(state([], { branch: null }));
    expect((await open().status()).branch).toBe('a1b2c3d');
    remote.status.mockResolvedValueOnce(state([], { branch: null, head: null }));
    expect((await open().status()).branch).toBe('');
  });

  it('外面有已暂存的改动，或改动太多没有列全时，不提交', async () => {
    await expect(open('src').commit('m')).rejects.toThrow('outside');
    remote.status.mockResolvedValueOnce(state(CHANGES.slice(1), { total: 9000 }));
    await expect(open('src').commit('m')).rejects.toThrow('outside');
    expect(remote.commit).not.toHaveBeenCalled();
    remote.status.mockResolvedValueOnce(state(CHANGES.slice(1)));
    expect(await open('src').commit('m')).toBe('new-head');
    expect(remote.commit).toHaveBeenCalledWith('m', 'mark');
  });
});

describe('暂存和放弃', () => {
  it('全部暂存时跳过不能在这里操作的；只选了它们时交给网关说明原因', async () => {
    const git = open('src');
    await git.stage(['.env', 'main.ts', 'new.ts']);
    await git.stage(['.env']);
    await git.unstage(['new.ts']);
    expect(remote.stage.mock.calls).toEqual([[['src/main.ts', 'src/new.ts']], [['src/.env']]]);
    expect(remote.unstage).toHaveBeenCalledWith(['src/new.ts']);
    expect(remote.status).toHaveBeenCalledOnce();
  });

  it('编辑器里看到的不是现在这一份时，不放弃', async () => {
    const git = open('src');
    await git.discard('main.ts');
    expect(remote.discard).toHaveBeenCalledWith(CHANGES[3]);
    remote.discard.mockClear();
    remote.status.mockResolvedValueOnce(state([{ ...CHANGES[3], version: 'v9' }]));
    expect(await problem(open('src').discard('main.ts'))).toBe('conflict');
    expect(await problem(open('src').discard('gone.ts'))).toBe('conflict');
    expect(remote.discard).not.toHaveBeenCalled();
    await open('src').discard('.env');
    expect(remote.discard).toHaveBeenCalledWith(CHANGES[1]);
  });
});

describe('差异', () => {
  it('两边是全文；新建和删除时有一边不存在', async () => {
    const git = open('src');
    remote.diff.mockResolvedValueOnce({
      patch: 'diff\n@@ -1 +1 @@\n-旧\n+now\n',
      binary: false,
      sizes: [null, null]
    });
    expect(await git.diff('main.ts', 'working')).toEqual({
      path: 'main.ts',
      kind: 'working',
      base: { exists: true, binary: false, text: '旧\n', byteLength: 4 },
      modified: { exists: true, binary: false, text: 'now\n', byteLength: 4 }
    });
    expect(remote.diff).toHaveBeenCalledWith('src/main.ts', false, undefined, 1_000_000);
    remote.diff.mockResolvedValueOnce({
      patch: 'diff\nnew file mode 100644\n@@ -0,0 +1 @@\n+a\n',
      binary: false,
      sizes: [null, null]
    });
    expect((await git.diff('main.ts', 'staged')).base).toEqual({
      exists: false,
      binary: false,
      text: null,
      byteLength: 0
    });
    remote.diff.mockResolvedValueOnce({
      patch: 'diff\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-a\n',
      binary: false,
      sizes: [null, null]
    });
    expect((await git.diff('main.ts', 'staged')).modified.exists).toBe(false);
  });

  it('二进制文件只有大小；没有内容变化时两边都是现在这一份', async () => {
    const git = open('src');
    remote.diff.mockResolvedValueOnce({ patch: 'diff\nBinary files differ\n', binary: true, sizes: [4, null] });
    expect(await git.diff('main.ts', 'working')).toMatchObject({
      base: { exists: true, binary: true, text: null, byteLength: 4 },
      modified: { exists: true, binary: true, text: null, byteLength: 0 }
    });
    expect(await git.diff('main.ts', 'working')).toMatchObject({
      base: { text: 'now\n' },
      modified: { text: 'now\n' }
    });
    expect(await git.diff('other.ts', 'working')).toMatchObject({ base: { text: '' } });
  });

  it('有冲突没解决的文件不显示差异', async () => {
    remote.status.mockResolvedValueOnce(state([{ path: 'a', index: 'U', worktree: 'U', conflict: true }]));
    expect(await problem(open().diff('a', 'working'))).toBe('unfinished');
  });
});

it('历史只有编号和标题', async () => {
  expect(await open().history()).toEqual([{ oid: 'a1', message: 'first' }]);
});
