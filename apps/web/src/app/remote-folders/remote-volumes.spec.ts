import { Injector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DesktopData } from '../data/desktop-data';
import type { DiskPath } from '../disk/disk-path';
import { configureServices } from '../testing/angular';
import { REMOTE_TARGET, fakePreferences, useFakeRemote } from '../testing/fake-remote-folder';
import { RemoteFolderClient, RemoteFolderError } from './remote-folder-client';
import { REMOTE_VOLUMES_KEY, RemoteDiskError, RemoteVolumes } from './remote-volumes';

vi.mock('./remote-folder-store', () => import('../testing/fake-remote-folder'));

const ROOT = ['Volumes', 'web'];
const MOUNT = { name: 'web', target: REMOTE_TARGET.id, share: 's', writable: true };
const settle = () => vi.advanceTimersByTimeAsync(600);

async function setup(mounts: readonly unknown[] = [], files: Readonly<Record<string, string | null>> = {}) {
  const remote = useFakeRemote({ 'notes.txt': 'hello', src: null, 'src/main.ts': 'code', ...files });
  const location = { databaseName: `aiao-desktop-${'0'.repeat(12)}` };
  configureServices([
    RemoteVolumes,
    fakePreferences({ [REMOTE_VOLUMES_KEY]: mounts }),
    { provide: DesktopData, useValue: { ready: Promise.resolve(), locationGuard: { location } } },
    ...remote.providers
  ]);
  const volumes = TestBed.inject(RemoteVolumes);
  await settle();
  const names = (path: DiskPath) => volumes.nodeAt(path)?.children?.map(({ name }) => name);
  return { remote, volumes, names };
}

beforeEach(() => {
  vi.useFakeTimers();
  const seen = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => seen.get(key) ?? null,
    setItem: (key: string, value: string) => seen.set(key, value)
  });
});
afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('「网络」里的电脑', () => {
  it('连上之前只有名字，连上后列出共享文件夹；重名的电脑加序号', async () => {
    const { remote, volumes } = await setup();
    remote.targets.set([
      REMOTE_TARGET,
      { ...REMOTE_TARGET, id: 'bbbbbbbb-0000', address: 'http://127.0.0.1:4401', capabilities: ['terminal'] }
    ]);
    await settle();
    expect(volumes.computers().map(({ name, state, shares }) => [name, state, shares.length])).toEqual([
      ['Mini', 'offline', 0],
      ['Mini 2', 'denied', 0]
    ]);
    remote.connect();
    await settle();
    expect(volumes.network('Mini')?.children?.[0]).toMatchObject({ name: 'web', remote: { share: 's' } });
    expect(volumes.network()?.children).toHaveLength(2);
    expect(volumes.network('other')).toBeNull();
  });

  it('打开共享文件夹后出现在磁盘列表里；重复打开得到同一个位置', async () => {
    const { remote, volumes } = await setup();
    await expect(volumes.mount(REMOTE_TARGET.id, 's')).rejects.toMatchObject({ problem: 'missing' });
    remote.connect();
    await settle();
    expect(await volumes.mount(REMOTE_TARGET.id, 's')).toEqual(ROOT);
    expect(await volumes.mount(REMOTE_TARGET.id, 's')).toEqual(ROOT);
    expect(volumes.volumes()).toEqual([{ ...MOUNT, computer: 'Mini', online: true }]);
    expect(volumes.nodeAt(ROOT)).toMatchObject({ name: 'web', kind: 'folder', remote: { writable: true } });
  });

  it('远程改成只读后跟着变，并记住，断线时也按只读显示', async () => {
    const { remote, volumes } = await setup([MOUNT]);
    remote.shares = [{ id: 's', name: 'web', writable: false }];
    remote.connect();
    await settle();
    expect(volumes.volumes()[0]).toMatchObject({ writable: false, online: true });
    remote.cut();
    await settle();
    expect(volumes.volumes()[0]).toMatchObject({ writable: false, online: false });
  });

  it('坏掉的记录跳过不显示', async () => {
    const { volumes } = await setup([MOUNT, { name: 'a/b', target: 't', share: 's', writable: true }, 1, null]);
    expect(volumes.volumes().map(({ name }) => name)).toEqual(['web']);
  });
});

describe('列出文件夹', () => {
  it('看着的文件夹跟着远程变；不看了就停', async () => {
    const { remote, volumes, names } = await setup([MOUNT]);
    remote.connect();
    await settle();
    expect(volumes.status(ROOT)).toBe('loading');
    const stop = volumes.observe(ROOT);
    const again = volumes.observe(ROOT);
    await settle();
    expect(names(ROOT)).toEqual(['notes.txt', 'src']);
    expect(volumes.status(ROOT)).toBeNull();
    expect(volumes.nodeAt([...ROOT, 'notes.txt'])).toMatchObject({ bytes: 5, remote: { version: 'v1' } });
    expect(volumes.nodeAt([...ROOT, 'src', 'main.ts'])).toBeNull();
    expect(volumes.expected([...ROOT, 'src', 'main.ts'])).toMatchObject({ name: 'main.ts', kind: 'file' });
    expect(volumes.expected(['Volumes', 'gone', 'x'])).toBeNull();

    remote.put('later.txt', '');
    remote.announce();
    await settle();
    expect(names(ROOT)).toContain('later.txt');
    stop();
    stop();
    remote.put('more.txt', '');
    remote.announce();
    await settle();
    expect(names(ROOT)).toContain('more.txt');
    again();
    remote.put('unseen.txt', '');
    remote.announce();
    await settle();
    expect(names(ROOT)).not.toContain('unseen.txt');
  });

  it('断线后仍是上次看到的内容；没看过的说明读不到', async () => {
    const { remote, volumes, names } = await setup([MOUNT]);
    remote.connect();
    await settle();
    expect(volumes.seenAt(REMOTE_TARGET.id)).toBeNull();
    volumes.observe(ROOT);
    await settle();
    expect(volumes.seenAt(REMOTE_TARGET.id)).toBeInstanceOf(Date);
    remote.cut();
    volumes.observe([...ROOT, 'src']);
    await settle();
    expect(names(ROOT)).toEqual(['notes.txt', 'src']);
    expect(volumes.status([...ROOT, 'src'])).toBe('offline');
    remote.mend();
    await settle();
    expect(names([...ROOT, 'src'])).toEqual(['main.ts']);
    expect(volumes.status(['Volumes', 'gone'])).toBe('missing');
  });

  it('界面换到别的文件夹时，先看新的再停旧的', async () => {
    const { remote, volumes, names } = await setup([MOUNT]);
    remote.connect();
    const paths = signal<readonly DiskPath[]>([ROOT, ['Desktop']]);
    const injector = Injector.create({ providers: [], parent: TestBed.inject(Injector) });
    runInInjectionContext(injector, () => volumes.follow(paths));
    await settle();
    expect(names(ROOT)).toEqual(['notes.txt', 'src']);
    paths.set([[...ROOT, 'src']]);
    await settle();
    expect(names([...ROOT, 'src'])).toEqual(['main.ts']);
  });

  it('看过很多层之后只留最近的', async () => {
    const folders = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`d${i}`, null]));
    const { remote, volumes } = await setup([MOUNT], folders);
    remote.connect();
    await settle();
    for (let i = 0; i < 70; i++) {
      const stop = volumes.observe([...ROOT, `d${i}`]);
      await settle();
      stop();
    }
    expect(volumes.status([...ROOT, 'd0'])).toBe('loading');
    expect(volumes.status([...ROOT, 'd69'])).toBeNull();
  });
});

describe('推出和删除登记', () => {
  it('推出后清掉本地的内容，远程的文件不变', async () => {
    const { remote, volumes } = await setup([MOUNT]);
    remote.connect();
    volumes.observe(ROOT);
    await settle();
    remote.contents.set('notes.txt', {
      id: 'b',
      share: 's',
      path: 'notes.txt',
      version: 'v1',
      state: 'pending',
      data: new Blob(['mine'])
    });
    await volumes.readUnsent(REMOTE_TARGET.id);
    await settle();
    expect(volumes.unsentOn(REMOTE_TARGET.id)).toBe(1);
    expect(volumes.unsentIn('web')).toMatchObject([{ path: 'notes.txt', state: 'pending' }]);
    expect(volumes.nodeAt([...ROOT, 'notes.txt'])).toMatchObject({ bytes: 4, remote: { unsent: 'pending' } });
    await volumes.eject('web');
    await settle();
    expect(volumes.volumes()).toEqual([]);
    expect(volumes.nodeAt(ROOT)).toBeNull();
    expect(volumes.unsentOn(REMOTE_TARGET.id)).toBe(0);
    expect(remote.contents.size).toBe(0);
    expect(remote.text('notes.txt')).toBe('hello');
  });

  it('登记被删除后，它的文件夹也去掉；登记读不懂时先都留着', async () => {
    const { remote, volumes } = await setup([MOUNT]);
    remote.connect();
    volumes.observe(ROOT);
    await settle();
    remote.unreadable.set(true);
    await settle();
    remote.unreadable.set(false);
    expect(volumes.volumes()).toHaveLength(1);
    remote.targets.set([]);
    await settle();
    expect(volumes.volumes()).toEqual([]);
    expect(remote.closed).toHaveBeenCalled();
    remote.targets.set([REMOTE_TARGET]);
    await settle();
    expect(volumes.volumes()).toEqual([]);
  });

  it('地址改了就换一条连接，旧的缓存关掉后再打开', async () => {
    const { remote, volumes } = await setup([MOUNT]);
    remote.connect();
    volumes.observe(ROOT);
    await settle();
    const before = volumes.machine(REMOTE_TARGET.id);
    remote.targets.set([{ ...REMOTE_TARGET, address: 'http://127.0.0.1:4500' }]);
    await settle();
    expect(volumes.machine(REMOTE_TARGET.id)).not.toBe(before);
    expect(remote.closed).toHaveBeenCalledTimes(1);
    volumes.observe(ROOT);
    await settle();
    expect(remote.opened).toHaveLength(2);
  });

  it('本地缓存的文件名放得进浏览器的限制', async () => {
    const { remote, volumes } = await setup([MOUNT]);
    remote.connect();
    volumes.observe(ROOT);
    await settle();
    expect(`${remote.opened[0]}@0_1.sqlite`.length).toBeLessThanOrEqual(56);
  });
});

it('Git 操作发给文件夹所在的电脑', async () => {
  const { volumes } = await setup([MOUNT]);
  const git = vi.spyOn(RemoteFolderClient.prototype, 'git').mockResolvedValue({ repository: null });
  expect(await volumes.git([...ROOT, 'src']).repository()).toBeNull();
  expect(git.mock.calls[0].slice(0, 3)).toEqual(['repository', 's', 'src']);
  expect(() => volumes.git(['Volumes', 'gone'])).toThrow(RemoteDiskError);
});

it('位置和错误说明', async () => {
  const { volumes } = await setup([MOUNT]);
  expect(volumes.locate([...ROOT, 'src', 'main.ts'])).toMatchObject({ share: 's', path: 'src/main.ts' });
  expect(() => volumes.locate(['Volumes', 'gone'])).toThrow(RemoteDiskError);
  expect(volumes.describe(new RemoteFolderError('full'), ROOT)).toMatchObject({ problem: 'full', code: 'EACCES' });
  const other = new Error('other');
  expect(volumes.describe(other, ROOT)).toBe(other);
  expect(await volumes.readUnsent('gone')).toEqual([]);
});
