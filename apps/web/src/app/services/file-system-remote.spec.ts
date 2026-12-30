import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DESKTOP_APP_MANIFESTS } from '../apps/app-manifests';
import { DesktopData } from '../data/desktop-data';
import { DesktopFile } from '../disk/desktop-file.entity';
import { DESKTOP, TRASH, type DiskPath } from '../disk/disk-path';
import { RemoteFiles } from '../remote-folders/remote-files';
import { REMOTE_VOLUMES_KEY, RemoteVolumes } from '../remote-folders/remote-volumes';
import { configureServices } from '../testing/angular';
import { stubLocks } from '../testing/browser';
import {
  FakeDesktopData,
  enforceDesktopFileIndex,
  restoreEntityStubs,
  stubFindAll
} from '../testing/fake-desktop-data';
import { REMOTE_TARGET, fakePreferences, useFakeRemote } from '../testing/fake-remote-folder';
import { appFilesOver } from './app-files';
import { ApplicationCatalog } from './application-catalog';
import { DESKTOP_APPS } from './desktop-apps';
import { FileSystem } from './file-system';
import { ImageThumbnailCache } from './image-thumbnail-cache';
import { Toast } from './toast';

vi.mock('./photo-encoder', () => ({ photoEncoder: () => async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }));
vi.mock('../remote-folders/remote-folder-store', () => import('../testing/fake-remote-folder'));

const ROOT = ['Volumes', 'web'];
const ARCHIVE = ['Volumes', 'old'];
const NOTES = [...ROOT, 'notes.txt'];
const settle = async () => {
  await vi.advanceTimersByTimeAsync(300);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(400);
};
const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);
const problem = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: { problem?: string }) => error.problem ?? error
  );

async function setup() {
  stubLocks();
  const data = Object.assign(new FakeDesktopData(), {
    locationGuard: { assertCurrent: vi.fn(), location: { databaseName: 'desktop' } }
  });
  const rows = data.table<DesktopFile>(DesktopFile);
  enforceDesktopFileIndex(rows);
  stubFindAll(DesktopFile, rows.rows$);
  const remote = useFakeRemote({ 'notes.txt': 'hello', src: null, 'src/main.ts': 'code' });
  remote.shares = [
    { id: 's', name: 'web', writable: true },
    { id: 'r', name: 'old', writable: false }
  ];
  const mounts = remote.shares.map(({ id, name, writable }) => ({
    name,
    target: REMOTE_TARGET.id,
    share: id,
    writable
  }));
  configureServices([
    FileSystem,
    RemoteVolumes,
    RemoteFiles,
    ApplicationCatalog,
    { provide: Toast, useValue: { show: vi.fn() } },
    { provide: ImageThumbnailCache, useValue: { remove: vi.fn(), clear: vi.fn() } },
    { provide: DESKTOP_APPS, useValue: DESKTOP_APP_MANIFESTS },
    { provide: DesktopData, useValue: data },
    { provide: ErrorHandler, useValue: { handleError: vi.fn() } },
    fakePreferences({ [REMOTE_VOLUMES_KEY]: mounts }),
    ...remote.providers
  ]);
  const fs = TestBed.inject(FileSystem);
  remote.connect();
  await settle();
  await fs.whenReady();
  TestBed.inject(RemoteVolumes).observe(ROOT);
  await settle();
  const names = (path: DiskPath) => fs.nodeAt(path)?.children?.map(({ name }) => name) ?? [];
  return { fs, remote, names };
}

beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-07-27T16:34:00Z') }));
afterEach(() => {
  TestBed.resetTestingModule();
  restoreEntityStubs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('远程文件夹和本地磁盘用同一套操作（ADESK-US-219）', () => {
  it('按路径取到「网络」、电脑和远程文件夹；只读的不能改', async () => {
    const { fs, names } = await setup();
    expect(fs.get(['Network'])?.children?.map(({ name }) => name)).toEqual(['Mini']);
    expect(fs.get(['Network', 'Mini'])?.children?.map(({ name }) => name)).toEqual(['web', 'old']);
    expect(fs.get(['Network', 'Mini', 'web'])).toBeNull();
    expect(names(ROOT)).toEqual(['notes.txt', 'src']);
    expect(fs.isLocked(ROOT)).toBe(false);
    expect(fs.isLocked(ARCHIVE)).toBe(true);
    expect(fs.isLocked(DESKTOP)).toBe(false);
    expect(fs.nodeToRestore([...ROOT, 'src', 'main.ts'])).toMatchObject({ name: 'main.ts', kind: 'file' });
    expect(fs.nodeToRestore([...DESKTOP, 'none'])).toBeNull();
  });

  it('读写、新建、改名、复制和移动都作用在远程电脑上', async () => {
    const { fs, remote } = await setup();
    expect(text(await fs.read(NOTES))).toBe('hello');
    expect(await fs.newFolder(ROOT)).toBe('untitled folder');
    expect(await fs.newFolder(ROOT, 'docs')).toBe('docs');
    expect(await fs.duplicate(NOTES)).toEqual([...ROOT, 'notes copy.txt']);
    await settle();
    expect(await fs.rename([...ROOT, 'notes copy.txt'], 'b.txt')).toEqual([...ROOT, 'b.txt']);
    await settle();
    expect(await fs.moveTo([...ROOT, 'b.txt'], [...ROOT, 'docs'])).toEqual([...ROOT, 'docs', 'b.txt']);
    expect(await fs.copyTo(NOTES, [...ROOT, 'docs'])).toEqual([...ROOT, 'docs', 'notes.txt']);
    expect([...remote.items.keys()].sort()).toEqual(
      ['docs', 'docs/b.txt', 'docs/notes.txt', 'notes.txt', 'src', 'src/main.ts', 'untitled folder'].sort()
    );
  });

  it('跨磁盘的复制和移动都留着原来的', async () => {
    const { fs, remote, names } = await setup();
    expect(await fs.copyTo([...ROOT, 'src'], DESKTOP)).toEqual([...DESKTOP, 'src']);
    await settle();
    expect(names([...DESKTOP, 'src'])).toEqual(['main.ts']);
    expect(text(await fs.read([...DESKTOP, 'src', 'main.ts']))).toBe('code');
    expect(await fs.moveTo([...DESKTOP, 'src'], ROOT)).toEqual([...ROOT, 'src 2']);
    expect(remote.text('src 2/main.ts')).toBe('code');
    expect(fs.nodeAt([...DESKTOP, 'src'])).not.toBeNull();
    expect(await fs.copyTo(NOTES, DESKTOP)).toEqual([...DESKTOP, 'notes.txt']);
  });

  it('把文件传进远程文件夹', async () => {
    const { fs, remote } = await setup();
    expect(await fs.importFiles(ROOT, [{ name: 'a.txt', data: bytes('a') }])).toEqual([[...ROOT, 'a.txt']]);
    expect(await fs.uploadFiles(ROOT, [{ name: 'notes.txt', data: new Blob(['b']) }])).toEqual([
      [...ROOT, 'notes 2.txt']
    ]);
    expect(remote.text('a.txt')).toBe('a');
    expect(await problem(fs.uploadFiles(ARCHIVE, [{ name: 'a.txt', data: new Blob(['b']) }]))).toBe('read_only');
  });

  it('远程没有废纸篓、压缩和替身；共享文件夹本身不能改名或移动', async () => {
    const { fs } = await setup();
    expect(await problem(fs.moveToTrash(NOTES))).toBe('trash');
    expect(await problem(fs.copyTo(NOTES, TRASH))).toBe('trash');
    expect(await problem(fs.compressToZip([NOTES], ROOT))).toBe('unsupported');
    expect(await problem(fs.makeAlias(NOTES))).toBe('unsupported');
    expect(await problem(fs.rename(ROOT, 'other'))).toBe('invalid');
    expect(await problem(fs.copyTo(ROOT, DESKTOP))).toBe('invalid');
    expect(await problem(fs.newFolder(ARCHIVE))).toBe('read_only');
  });

  it('应用读写远程文件时核对版本，和本地文件同一个入口', async () => {
    const { fs, remote } = await setup();
    const files = appFilesOver(fs);
    const found = await files.snapshot(NOTES, 100);
    if (found.kind !== 'ok') throw new Error(found.kind);
    remote.put('notes.txt', 'theirs');
    expect(await files.replace(NOTES, bytes('mine'), found.stamp)).toEqual({ kind: 'changed' });
  });
});
