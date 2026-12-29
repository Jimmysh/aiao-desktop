import { expect, it, vi } from 'vitest';

import { RemoteFolderError } from './remote-folder-client';
import { RemoteGit } from './remote-git';

const STATE = {
  repository: { path: 'site', branch: 'main' },
  head: 'a1',
  branch: 'main',
  upstream: null,
  ahead: 0,
  behind: 0,
  remote: null,
  unfinished: false,
  staged: 'mark',
  changes: [
    { path: 'b.txt', index: '.', worktree: 'M', version: 'v1' },
    { path: 'a.txt', index: '.', worktree: '?', version: 'v2' }
  ],
  total: 2
};
const COMMIT = { id: 'a1', author: 'A', email: 'a@example.com', date: '2026-12-30T00:00:00Z', subject: 'first' };

const run = vi.fn<(operation: string, share: string, path: string, body?: object) => Promise<object>>();
const git = new RemoteGit({ git: run }, 's', 'site');
const problem = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: unknown) => (error as RemoteFolderError).problem
  );

it('问出文件夹在哪个仓库里', async () => {
  run.mockResolvedValueOnce({ repository: null });
  expect(await git.repository()).toBeNull();
  run.mockResolvedValueOnce({ repository: { path: '', branch: null } });
  expect(await git.repository()).toEqual({ path: '', branch: null });
  run.mockResolvedValueOnce({});
  expect(await problem(git.repository())).toBe('unavailable');
});

it('改动按路径排，暂存前后位置不变', async () => {
  run.mockResolvedValueOnce(STATE);
  expect((await git.status()).changes.map(({ path }) => path)).toEqual(['a.txt', 'b.txt']);
});

it('每个操作只发需要的内容，都带回新状态', async () => {
  run.mockReset().mockResolvedValue(STATE);
  await git.init();
  await git.commit('说明', 'mark');
  await git.discard({ path: 'b.txt', index: '.', worktree: 'M', version: 'v1' });
  await git.switchTo('next', true);
  await git.fetch();
  await git.pull('main');
  expect((await git.push('main')).head).toBe('a1');
  expect(run.mock.calls.map(([operation, share, path, body]) => [operation, `${share}:${path}`, body])).toEqual([
    ['init', 's:site', undefined],
    ['commit', 's:site', { message: '说明', staged: 'mark' }],
    ['discard', 's:site', { files: [{ path: 'b.txt', version: 'v1' }] }],
    ['switch', 's:site', { branch: 'next', create: true }],
    ['fetch', 's:site', undefined],
    ['pull', 's:site', { branch: 'main' }],
    ['push', 's:site', { branch: 'main' }]
  ]);
});

it('文件很多时分批暂存；没有文件时只读一次状态', async () => {
  run.mockReset().mockResolvedValue(STATE);
  const files = Array.from({ length: 2001 }, (_, index) => `f${index}`);
  await git.stage(files);
  expect(run.mock.calls.map(([, , , body]) => (body as { files: string[] }).files.length)).toEqual([1000, 1000, 1]);
  run.mockClear();
  await git.unstage([]);
  expect(run.mock.calls.map(([operation]) => operation)).toEqual(['status']);
});

it('读取差异、历史和分支', async () => {
  run.mockResolvedValueOnce({ patch: '', binary: true, sizes: [null, 7] });
  expect(await git.diff('a.txt', false)).toEqual({ patch: '', binary: true, sizes: [null, 7] });
  run.mockResolvedValueOnce({ commits: [COMMIT], more: false });
  expect(await git.log(0)).toEqual({ commits: [COMMIT], more: false });
  run.mockResolvedValueOnce({ branches: ['main'] });
  expect(await git.branches()).toEqual(['main']);
});

it('看不懂的回答不当成结果', async () => {
  const answers: readonly [() => Promise<unknown>, object][] = [
    [() => git.status(), { ...STATE, ahead: -1 }],
    [() => git.status(), { ...STATE, head: undefined }],
    [() => git.status(), { ...STATE, staged: undefined }],
    [() => git.status(), { ...STATE, repository: null }],
    [() => git.status(), { ...STATE, changes: [null] }],
    [() => git.status(), { ...STATE, changes: [{ ...STATE.changes[0], blocked: 'other' }] }],
    [() => git.diff('a.txt', true), { patch: 1, binary: false }],
    [() => git.diff('a.txt', true), { patch: '', binary: true, sizes: ['1', 2] }],
    [() => git.log(0), { commits: [{ ...COMMIT, date: 0 }], more: false }],
    [() => git.log(0), { commits: [null], more: false }],
    [() => git.branches(), { branches: [1] }]
  ];
  for (const [ask, answer] of answers) {
    run.mockResolvedValueOnce(answer);
    expect(await problem(ask())).toBe('unavailable');
  }
});
