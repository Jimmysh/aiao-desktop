import { decodeBase64, encodeBase64, type DesktopWorkspaceRequest } from '@aiao/orbit/desktop';
import { TestBed } from '@angular/core/testing';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';

import { DesktopData } from '../data/desktop-data';
import type { DiskPath } from '../disk/disk-path';
import type { DesktopOpenOptions } from '../services/desktop-apps';
import { WindowManager } from '../services/window-manager';
import { configureServices } from '../testing/angular';
import { REMOTE_TARGET, fakePreferences, useFakeRemote } from '../testing/fake-remote-folder';
import { RemoteFolderClient } from './remote-folder-client';
import { REMOTE_VOLUMES_KEY, RemoteVolumes } from './remote-volumes';
import type { ConflictChoice, WorkspaceConflict } from './remote-workspace';
import { RemoteWorkspaces } from './remote-workspaces';

vi.mock('./remote-folder-store', () => import('../testing/fake-remote-folder'));

type WithoutProject<T> = T extends DesktopWorkspaceRequest ? Omit<T, 'projectId'> : never;
interface Snapshot {
  readonly revision: number;
  readonly files: readonly { readonly path: string; readonly bytes: string }[];
}

const ROOT = ['Volumes', 'web'];
const FILES = { 'notes.txt': 'one\ntwo\nthree\n', src: null, 'src/main.ts': 'code' };
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encoded = (content: string) => encodeBase64(new TextEncoder().encode(content));
const settle = () => vi.advanceTimersByTimeAsync(600);

async function setup({
  path = ROOT,
  files = FILES
}: { path?: DiskPath; files?: Readonly<Record<string, string | null>> } = {}) {
  const remote = useFakeRemote(files);
  const mount = { name: 'web', target: REMOTE_TARGET.id, share: 's', writable: true };
  const windows = { open: vi.fn<(app: string, options: DesktopOpenOptions) => void>() };
  configureServices([
    RemoteVolumes,
    RemoteWorkspaces,
    fakePreferences({ [REMOTE_VOLUMES_KEY]: [mount] }),
    {
      provide: DesktopData,
      useValue: {
        ready: Promise.resolve(),
        locationGuard: { location: { databaseName: `aiao-desktop-${'0'.repeat(12)}` } }
      }
    },
    { provide: WindowManager, useValue: windows },
    ...remote.providers
  ]);
  const service = TestBed.inject(RemoteWorkspaces);
  await settle();
  remote.connect();
  await settle();
  await service.open(path);
  const [app, options] = windows.open.mock.lastCall!;
  expect(app).toBe('vscode');
  const projectId = options.projectId!;
  const write = vi.mocked(RemoteFolderClient.prototype.write);
  write.mockClear();
  const call = (request: WithoutProject<DesktopWorkspaceRequest>, signal?: AbortSignal) =>
    service.call(
      options,
      { ...request, projectId } as DesktopWorkspaceRequest,
      signal && ({ signal, waitForUser: (work: Promise<unknown>) => work } as never)
    );
  const load = async () => (await call({ operation: 'open' })) as unknown as Snapshot;
  /** 像编辑器那样：每次交回全部文件。 */
  const save = async (from: Snapshot, edits: Readonly<Record<string, string>>, removedPaths: string[] = []) => {
    const kept = from.files.filter(({ path: name }) => !(name in edits) && !removedPaths.includes(name));
    const changed = Object.entries(edits).map(([name, content]) => ({ path: name, base64: encoded(content) }));
    return (await call({
      operation: 'save',
      expectedRevision: from.revision,
      files: [...kept.map(({ path: name, bytes }) => ({ path: name, base64: bytes })), ...changed],
      removedPaths
    })) as unknown as Snapshot;
  };
  const conflict = () => vi.waitUntil(() => service.find(projectId)?.conflict());
  /** 依次回答每个冲突，返回当时看到的。 */
  const answer = async (...choices: ConflictChoice[]) => {
    const asked: WorkspaceConflict[] = [];
    for (const choice of choices) {
      const item = await conflict();
      assert(item);
      asked.push(item);
      item.answer(choice);
      await vi.waitUntil(() => service.find(projectId)?.conflict() !== item);
    }
    return asked;
  };
  return { remote, service, windows, options, projectId, write, call, load, save, answer, conflict };
}
const contents = ({ files }: Snapshot) =>
  Object.fromEntries(files.map(({ path, bytes }) => [path, text(decodeBase64(bytes))]));
const failure = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: unknown) => (error as Error).message
  );

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value)
  });
});
afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('打开', () => {
  it('窗口写明是哪台电脑的哪个文件夹；编辑器从项目编号里看不出来', async () => {
    const { options, service, remote, projectId } = await setup({ path: [...ROOT, 'src'] });
    expect(options.workspacePath).toEqual([...ROOT, 'src']);
    expect(projectId).toMatch(/^remote-[\da-f]{48}$/u);
    expect(await service.prepare(options)).toEqual({ repository: false });
    remote.repository = '';
    expect(await service.prepare(options)).toEqual({ repository: true });
    service.close(projectId);
    expect(service.find(projectId)).toBeUndefined();
  });

  it('不载入凭据和链接，也不载入编辑器分不清的名字，并记下有几个', async () => {
    const { remote, load, service, projectId } = await setup();
    remote.put('.env', 'SECRET', { blocked: 'locked' });
    remote.put('link', 'x', { link: true });
    remote.put('NOTES.txt', 'only the case differs');
    expect(contents(await load())).toEqual({ 'notes.txt': FILES['notes.txt'], 'src/main.ts': 'code' });
    expect(service.find(projectId)?.skipped()).toBe(3);
  });

  it('超过上限时说明是哪一项', async () => {
    const { remote, service, options } = await setup();
    const reason = () => failure(service.prepare(options));
    remote.put('big.bin', 'x'.repeat(2 * 1024 * 1024 + 1));
    expect(await reason()).toBe('remoteWorkspace.fileTooLarge');
    remote.items.delete('big.bin');
    for (let index = 0; index < 11; index++) remote.put(`part-${index}`, 'x'.repeat(2 * 1024 * 1024));
    expect(await reason()).toBe('remoteWorkspace.tooLarge');
    for (let index = 0; index < 2000; index++) remote.put(`many-${index}`, '');
    expect(await reason()).toBe('remoteWorkspace.tooMany');
  });

  it('文件夹换过就不再认；没连上时说明原因，不带出地址', async () => {
    const { service, options, remote, load } = await setup();
    expect(await failure(service.prepare({ ...options, workspacePath: [...ROOT, 'src'] }))).toContain('no longer');
    remote.cut();
    remote.reachable = false;
    expect(await failure(load())).toBe('Not connected to the remote computer.');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(RemoteFolderClient.prototype.tree).mockRejectedValueOnce(new Error('http://192.168.1.9/secret'));
    remote.reachable = true;
    expect(await failure(load())).not.toContain('192.168');
  });
});

describe('保存', () => {
  it('只写用户改过的文件，带着读到的版本；没改就什么都不写', async () => {
    const { remote, load, save, write } = await setup();
    const { version } = remote.items.get('notes.txt')!;
    const opened = await load();
    await save(opened, {});
    expect(write).not.toHaveBeenCalled();
    const saved = await save(opened, { 'notes.txt': 'mine' });
    expect(contents(saved)).toEqual({ 'notes.txt': 'mine', 'src/main.ts': 'code' });
    expect(write.mock.calls.map(([, path, , known]) => [path, known])).toEqual([['notes.txt', version]]);
    await save(saved, { 'notes.txt': 'mine again' });
    expect(remote.text('notes.txt')).toBe('mine again');
  });

  it('新文件连同文件夹一起建好；删掉的文件从远程删除', async () => {
    const { remote, load, save } = await setup();
    const saved = await save(await load(), { 'docs/guide/new.md': 'new' }, ['notes.txt']);
    expect(remote.text('docs/guide/new.md')).toBe('new');
    expect(remote.items.has('notes.txt')).toBe(false);
    expect(Object.keys(contents(saved)).sort()).toEqual(['docs/guide/new.md', 'src/main.ts']);
  });

  it('一次删掉全部文件', async () => {
    const { remote, load, save } = await setup();
    const opened = await load();
    expect(contents(await save(opened, {}, Object.keys(contents(opened))))).toEqual({});
    expect([remote.items.has('notes.txt'), remote.items.has('src/main.ts')]).toEqual([false, false]);
  });

  it('没收到上一次的结果，拿着更早的一份再存一次，也能存好', async () => {
    const { remote, load, save, write } = await setup();
    const opened = await load();
    await save(opened, { 'notes.txt': 'mine' });
    write.mockClear();
    await save(opened, { 'notes.txt': 'mine' });
    expect(write).not.toHaveBeenCalled();
    await save(opened, { 'notes.txt': 'mine 2' });
    expect(remote.text('notes.txt')).toBe('mine 2');
    expect(await failure(save({ ...opened, revision: 5 }, {}))).toBe('remoteWorkspace.stale');
  });

  it('用 CRLF 换行的文件保存后仍然是 CRLF，编辑器自己统一成 LF 也不受影响', async () => {
    const { remote, load, save, write } = await setup({
      files: { 'a.txt': 'one\r\ntwo\r\n', 'b.txt': 'one\r\ntwo\n' }
    });
    const saved = await save(await load(), { 'a.txt': 'ONE\ntwo\nthree', 'b.txt': 'ONE\ntwo\n' });
    expect([remote.text('a.txt'), remote.text('b.txt')]).toEqual(['ONE\r\ntwo\r\nthree', 'ONE\ntwo\n']);
    expect(contents(saved)['a.txt']).toBe('ONE\ntwo\nthree');
    write.mockClear();
    await save(saved, {});
    expect(write).not.toHaveBeenCalled();
    remote.put('a.txt', 'ONE\r\ntwo\r\nthree');
    await save(saved, { 'a.txt': 'ONE\nTWO\nthree' });
    expect(remote.text('a.txt')).toBe('ONE\r\nTWO\r\nthree');
    expect(contents(await load())['a.txt']).toBe('ONE\r\nTWO\r\nthree');
  });

  it('只有修改时间变了，不算冲突', async () => {
    const { remote, load, save } = await setup();
    const opened = await load();
    remote.put('notes.txt', FILES['notes.txt']);
    await save(opened, { 'notes.txt': 'mine' });
    expect(remote.text('notes.txt')).toBe('mine');
  });

  it('只读的共享和超过上限的内容都不写', async () => {
    const { remote, load, save, write } = await setup();
    const opened = await load();
    expect(await failure(save(opened, { 'notes.txt': 'x'.repeat(2 * 1024 * 1024 + 1) }))).toBe(
      'remoteWorkspace.saveTooLarge'
    );
    remote.shares = [{ id: 's', name: 'web', writable: false }];
    remote.cut();
    await settle();
    remote.mend();
    await settle();
    expect(await failure(save(opened, { 'notes.txt': 'mine' }))).toContain('shared as read-only');
    expect(write).not.toHaveBeenCalled();
  });
});

describe('远程也改过', () => {
  it('取消：不写，编辑内容留着，之后再存仍然会问', async () => {
    const { remote, load, save, answer } = await setup();
    const opened = await load();
    remote.put('notes.txt', 'theirs');
    const first = failure(save(opened, { 'notes.txt': 'mine', 'src/main.ts': 'also mine' }));
    const [asked] = await answer('cancel');
    expect([text(asked.theirs!), text(asked.mine), asked.copy, asked.total]).toEqual([
      'theirs',
      'mine',
      'notes (Mini).txt',
      1
    ]);
    expect(await first).toBe('remoteWorkspace.notSaved');
    expect(remote.text('notes.txt')).toBe('theirs');
    expect(remote.text('src/main.ts')).toBe('also mine');
    const second = save(opened, { 'notes.txt': 'mine', 'src/main.ts': 'also mine' });
    await answer('replace');
    expect(contents(await second)['notes.txt']).toBe('mine');
    expect(remote.text('notes.txt')).toBe('mine');
  });

  it('保留两份：远程那一份存在旁边，并在编辑器里打开', async () => {
    const { remote, windows, load, save, answer, projectId } = await setup();
    const opened = await load();
    remote.put('notes.txt', 'theirs');
    const work = save(opened, { 'notes.txt': 'mine' });
    await answer('keepBoth');
    /* 返回的只能是编辑器已经知道的内容，另一份等它重新载入时再给。 */
    expect(Object.keys(contents(await work))).toEqual(['notes.txt', 'src/main.ts']);
    expect([remote.text('notes.txt'), remote.text('notes (Mini).txt')]).toEqual(['mine', 'theirs']);
    expect(windows.open).toHaveBeenLastCalledWith('vscode', { projectId, workspaceFile: 'notes (Mini).txt' });
    expect(contents(await load())['notes (Mini).txt']).toBe('theirs');
  });

  it('等用户决定的时候远程又变了，再问一次；已经删除的可以重新保存', async () => {
    const { remote, load, save, answer, conflict } = await setup();
    const opened = await load();
    remote.put('notes.txt', 'theirs 1');
    const work = save(opened, { 'notes.txt': 'mine' });
    const first = await conflict();
    remote.put('notes.txt', 'theirs 2');
    first!.answer('replace');
    await vi.waitUntil(async () => text((await conflict())!.theirs!) === 'theirs 2');
    remote.items.delete('notes.txt');
    const [second, third] = await answer('replace', 'replace');
    expect([text(second.theirs!), third.theirs]).toEqual(['theirs 2', null]);
    await work;
    expect(remote.text('notes.txt')).toBe('mine');
  });

  it('等用户决定时关闭窗口，不写', async () => {
    const { remote, call, load, conflict } = await setup();
    const opened = await load();
    remote.put('notes.txt', 'theirs');
    const stop = new AbortController();
    const files = [{ path: 'notes.txt', base64: encoded('mine') }];
    const work = failure(call({ operation: 'save', expectedRevision: opened.revision, files }, stop.signal));
    await conflict();
    stop.abort();
    expect(await work).not.toBe('ok');
    expect(remote.text('notes.txt')).toBe('theirs');
  });

  it('重新载入之后保存：照着旧内容改的要问，照着新内容改的直接存', async () => {
    const { remote, load, save, answer } = await setup();
    await load();
    remote.put('notes.txt', 'one\ntwo\nthree\nfour\n');
    remote.put('src/main.ts', 'theirs');
    const again = await load();
    const work = save(again, { 'notes.txt': 'ONE\ntwo\nthree\n' });
    const [asked] = await answer('replace');
    expect(text(asked.theirs!)).toBe('one\ntwo\nthree\nfour\n');
    const saved = await work;
    remote.put('notes.txt', 'one\ntwo\nthree\nfour\n');
    await load();
    await save(await load(), { 'notes.txt': 'one\ntwo\nthree\nfour\nfive\n' });
    expect(remote.text('notes.txt')).toBe('one\ntwo\nthree\nfour\nfive\n');
    expect(contents(saved)['src/main.ts']).toBe('theirs');
  });

  it('刷新桌面之后，期间变过的文件第一次保存前要问；没变过的不问', async () => {
    const { remote, service, projectId, load, save, answer } = await setup();
    await load();
    service.close(projectId);
    remote.put('notes.txt', 'theirs');
    const again = await load();
    const work = save(again, { 'notes.txt': 'draft', 'src/main.ts': 'fine' });
    const [asked] = await answer('replace');
    expect([asked.path, asked.total]).toEqual(['notes.txt', 1]);
    await work;
    expect([remote.text('notes.txt'), remote.text('src/main.ts')]).toEqual(['draft', 'fine']);
  });
});

describe('改名、移动和删除', () => {
  it('在远程执行，并跟着换位置；目标文件夹不在时先建好', async () => {
    const { remote, call, load, save } = await setup();
    await load();
    await call({ operation: 'rename', path: 'notes.txt', destination: 'readme.txt' });
    await call({ operation: 'move', path: 'src', destination: 'lib/code' });
    expect([...remote.items.keys()].sort()).toEqual(['lib', 'lib/code', 'lib/code/main.ts', 'readme.txt']);
    const opened = await load();
    await save(opened, { 'lib/code/main.ts': 'moved' });
    expect(remote.text('lib/code/main.ts')).toBe('moved');
    await call({ operation: 'remove', path: 'readme.txt' });
    expect(remote.items.has('readme.txt')).toBe(false);
  });

  it('同名、已经改过或不存在时不做，并说明原因', async () => {
    const { remote, call, load } = await setup();
    await load();
    expect(await failure(call({ operation: 'rename', path: 'notes.txt', destination: 'src' }))).toContain(
      'already exists'
    );
    remote.put('notes.txt', 'theirs');
    expect(await failure(call({ operation: 'remove', path: 'notes.txt' }))).not.toBe('ok');
    expect(await failure(call({ operation: 'remove', path: 'other.txt' }))).toContain('no longer');
    expect(remote.text('notes.txt')).toBe('theirs');
  });
});

describe('源代码管理', () => {
  const state = (changes: readonly object[]) => ({
    repository: { path: '', branch: 'main' },
    head: 'a1',
    branch: 'main',
    upstream: null,
    ahead: 0,
    behind: 0,
    remote: null,
    unfinished: false,
    staged: 'mark',
    changes,
    total: changes.length
  });

  it('每个操作都交给远程的 Git；放弃改动后换成远程现在的内容', async () => {
    const { remote, call, load } = await setup();
    remote.repository = '';
    await load();
    const { version } = remote.items.get('notes.txt')!;
    const change = { path: 'notes.txt', index: '.', worktree: 'M', version };
    remote.git.mockImplementation(operation => {
      if (operation === 'log') return { commits: [], more: false };
      if (operation === 'diff') return { patch: '', binary: false, sizes: [null, null] };
      if (operation === 'discard') remote.put('notes.txt', 'original');
      return state([change]);
    });
    expect(await call({ operation: 'status' })).toMatchObject({ entries: [{ path: 'notes.txt' }] });
    await call({ operation: 'stage', paths: ['notes.txt'] });
    await call({ operation: 'unstage', paths: ['notes.txt'] });
    expect(await call({ operation: 'readDiff', path: 'notes.txt', kind: 'working' })).toMatchObject({
      path: 'notes.txt'
    });
    expect(await call({ operation: 'commit', message: 'm' })).toBe('a1');
    expect(await call({ operation: 'history' })).toEqual([]);
    expect(await call({ operation: 'readHead', path: 'notes.txt' } as never)).toBeNull();
    const after = (await call({ operation: 'discardWorking', path: 'notes.txt' })) as unknown as Snapshot;
    expect(contents(after)['notes.txt']).toBe('original');
    /* 编辑器里的不是现在这一份，不放弃。 */
    expect(await failure(call({ operation: 'discardWorking', path: 'notes.txt' }))).toBe(
      'remoteWorkspace.notDiscarded'
    );
    remote.git.mockImplementation(operation => {
      remote.items.delete('notes.txt');
      return state(operation === 'discard' ? [] : [{ path: 'notes.txt', index: '.', worktree: 'D' }]);
    });
    await call({ operation: 'status' });
    const gone = (await call({ operation: 'discardWorking', path: 'notes.txt' })) as unknown as Snapshot;
    expect(Object.keys(contents(gone))).toEqual(['src/main.ts']);
  });

  it('不是仓库、仓库在共享外面，或做不到的操作，都说明原因', async () => {
    const { remote, call, load } = await setup();
    await load();
    expect(await failure(call({ operation: 'status' }))).toBe('apps.finder.git.problem.not_repository');
    remote.repository = 'elsewhere';
    await load();
    expect(await failure(call({ operation: 'status' }))).toBe('apps.finder.git.problem.not_repository');
    expect(await failure(call({ operation: 'pull' } as never))).toBe('remoteWorkspace.useFinder');
  });
});
