import { signal } from '@angular/core';
import { Subject, concat, defer, map, of } from 'rxjs';
import { vi, type Mock } from 'vitest';

import { Preferences } from '../data/preferences';
import { sameName } from '../disk/disk-path';
import { RemoteFiles } from '../remote-folders/remote-files';
import {
  RemoteFolderClient,
  RemoteFolderError,
  RemoteTooLargeError,
  type RemoteFolderAccess,
  type RemoteFolderProblem
} from '../remote-folders/remote-folder-client';
import type { RemoteBlocked, RemoteEntry, RemoteShare } from '../remote-folders/remote-folder-protocol';
import type {
  RemoteFolderStore,
  RemoteFolderView,
  StagedFile,
  StoredContent
} from '../remote-folders/remote-folder-store';
import { RemoteVolumes } from '../remote-folders/remote-volumes';
import { GatewayConnections, type GatewayFrame, type GatewayLoss } from '../services/gateway-connections';
import { GatewayPairings } from '../services/gateway-pairings';
import { RemoteTargets, type RemoteTarget } from '../services/remote-targets';

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

interface Item {
  readonly data: string | null;
  readonly version: string;
  readonly blocked?: RemoteBlocked;
  readonly link?: boolean;
}
interface Listener {
  receive(frame: GatewayFrame): void;
  lost(reason: GatewayLoss): void;
}

export const REMOTE_TARGET: RemoteTarget = {
  id: 'aaaaaaaa-0000',
  name: 'Mini',
  system: 'macOS',
  address: 'http://127.0.0.1:4400',
  capabilities: ['files']
};

/**
 * 一台假的远程电脑，共享一个叫 `web` 的文件夹：顶替网关连接、共享文件夹接口和本地缓存，规则与网关一致
 * （核对版本、不覆盖同名、读不到的条目不给内容）。用 `cut()` / `mend()` 断开和恢复。
 */
export class FakeRemote {
  private readonly changed = new Subject<void>();
  private readonly seen = new Map<string, readonly RemoteEntry[]>();
  private readonly listeners = new Set<Listener>();
  private serial = 0;
  readonly items = new Map<string, Item>();
  readonly contents = new Map<string, StoredContent>();
  /** 还留着的下载临时文件。 */
  readonly staged = new Set<string>();
  storage = true;
  readonly targets = signal<readonly RemoteTarget[]>([REMOTE_TARGET]);
  /** 登记的内容坏了，读不出来。 */
  readonly unreadable = signal(false);
  readonly status = signal<readonly { address: string; state: string }[]>([]);
  shares: RemoteShare[] = [{ id: 's', name: 'web', writable: true }];
  /** 整个共享所在的仓库在共享里的位置；不是仓库时为 `null`。 */
  repository: string | null = null;
  /** Git 操作的回答，按操作名。 */
  readonly git: Mock<(operation: string, body?: object) => object> = vi.fn(() => this.fail('not_repository'));
  /** 本人断开了这台电脑。 */
  readonly held = signal(false);
  reachable = true;
  /** 已经打开过的本地缓存的库名。 */
  readonly opened: string[] = [];
  readonly closed: Mock<(databaseName: string) => void> = vi.fn();

  /** 提供给 `configureServices`：登记、网关连接和偏好。 */
  readonly providers = [
    { provide: RemoteTargets, useValue: { entries: () => (this.unreadable() ? this.corrupt() : this.targets()) } },
    {
      provide: GatewayConnections,
      useValue: { status: this.status, join: (...args: unknown[]) => this.join(args[3]) }
    },
    { provide: GatewayPairings, useValue: { held: () => this.held() } }
  ];

  constructor(files: Readonly<Record<string, string | null>> = {}) {
    for (const [path, data] of Object.entries(files)) this.put(path, data);
    for (const [name, method] of Object.entries(this.client()))
      vi.spyOn(RemoteFolderClient.prototype, name as keyof RemoteFolderClient).mockImplementation(method as never);
  }

  /** 在远程电脑上直接改；`data` 为 `null` 是文件夹。 */
  put(path: string, data: string | null, extra: Omit<Partial<Item>, 'data' | 'version'> = {}): string {
    const version = `v${++this.serial}`;
    this.items.set(path, { data, version, ...extra });
    return version;
  }

  text(path: string): string | null | undefined {
    return this.items.get(path)?.data;
  }

  /** 远程通知「有变化」。 */
  announce(): void {
    for (const listener of this.listeners) listener.receive({ kind: 'folders_changed', share: 's', path: '' });
  }

  connect(): void {
    this.reachable = true;
    this.status.set([{ address: REMOTE_TARGET.address, state: 'connected' }]);
  }

  cut(): void {
    this.reachable = false;
    for (const listener of this.listeners) listener.lost('disconnected');
  }

  mend(): void {
    this.reachable = true;
    for (const listener of this.listeners) listener.receive({ kind: 'ready', folders: true });
  }

  store(databaseName: string): RemoteFolderStore {
    this.opened.push(databaseName);
    const keep = async (content: Omit<StoredContent, 'id'>) => {
      const id = `body-${++this.serial}`;
      this.contents.set(content.path, { ...content, id });
      return id;
    };
    return {
      folder: (_share, path) => defer(() => concat(of(undefined), this.changed)).pipe(map(() => this.view(path))),
      invalidate: () => this.changed.next(),
      content: async (_share, path) => this.contents.get(path) ?? null,
      keep: vi.fn(keep),
      forget: async (_share, path) => void this.contents.delete(path),
      stage: async () => this.stage(),
      clear: async () => this.contents.clear(),
      unsent: async () => [...this.contents.values()].filter(({ state }) => state !== 'cached'),
      close: async () => this.closed(databaseName)
    };
  }

  /** 没有文件存储的浏览器（隐私窗口）里是 `null`。 */
  private stage(): StagedFile | null {
    if (!this.storage) return null;
    const id = `staged-${++this.serial}`;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    this.staged.add(id);
    return {
      into: new WritableStream({ write: chunk => void chunks.push(chunk) }),
      file: async () => new Blob(chunks),
      remove: async () => void this.staged.delete(id)
    };
  }

  private join(listener: unknown) {
    const own = listener as Listener;
    this.listeners.add(own);
    queueMicrotask(() => own.receive({ kind: 'ready', folders: true }));
    return {
      opened: Promise.resolve(),
      send: ({ folders }: { folders: { share: string; path: string }[] }) => {
        for (const folder of folders) queueMicrotask(() => own.receive({ kind: 'folders_watching', ...folder }));
        return true;
      },
      reconnect: () => false,
      close: () => this.listeners.delete(own),
      headers: () => (this.reachable ? {} : undefined)
    };
  }

  private view(path: string): RemoteFolderView {
    if (!this.reachable) {
      const entries = this.seen.get(path);
      return entries ? { entries } : { problem: 'offline' };
    }
    if (path && this.items.get(path)?.data !== null) return { problem: 'missing' };
    const entries = this.list(path);
    this.seen.set(path, entries);
    return { entries };
  }

  private corrupt(): never {
    throw new Error('corrupt');
  }

  private entry(path: string): RemoteEntry {
    const { data, version, blocked, link } = this.items.get(path) ?? this.fail('missing');
    return {
      id: path,
      share: 's',
      parent: parentOf(path),
      name: nameOf(path),
      path,
      kind: data === null ? 'directory' : 'file',
      size: blocked ? 0 : (data?.length ?? 0),
      modified: 1000,
      version,
      link: link ?? false,
      blocked: blocked ?? null
    };
  }

  private list(path: string): readonly RemoteEntry[] {
    return [...this.items.keys()].filter(item => parentOf(item) === path).map(item => this.entry(item));
  }

  private inside(path: string): string[] {
    return [...this.items.keys()].filter(item => item === path || item.startsWith(`${path}/`));
  }

  private fail(problem: RemoteFolderProblem): never {
    throw new RemoteFolderError(problem);
  }

  private check(path: string, version?: string): void {
    if (version !== undefined && this.entry(path).version !== version) this.fail('conflict');
  }

  private free(path: string): void {
    if (parentOf(path) && !this.items.has(parentOf(path))) this.fail('missing');
    if (this.list(parentOf(path)).some(({ name }) => sameName(name, nameOf(path)))) this.fail('exists');
  }

  /** 接口的每个方法；没连上时和真的一样报 `offline`。 */
  private client(): Record<string, (...args: never[]) => unknown> {
    type Client = RemoteFolderClient;
    const methods: Partial<Client> = {
      shares: async () => this.shares,
      list: async (_share, path) => this.list(path),
      search: async (_share, path, query) =>
        this.inside(path)
          .concat(path ? [] : [...this.items.keys()])
          .filter(item => nameOf(item).includes(query))
          .map(item => this.entry(item)),
      tree: async (_share, path, limit) => {
        const all = [...this.items].filter(
          ([item, { data }]) => data !== null && (!path || item.startsWith(`${path}/`))
        );
        const files = all
          .filter(([, { blocked, link }]) => !blocked && !link)
          .map(([item, { data, version }]) => {
            return { path: path ? item.slice(path.length + 1) : item, size: data!.length, version };
          });
        return {
          repository: this.repository,
          files: files.length > limit ? [] : files,
          count: files.length,
          bytes: files.reduce((sum, { size }) => sum + size, 0),
          largest: files.toSorted((a, b) => b.size - a.size)[0] ?? null,
          skipped: all.length - files.length,
          partial: false
        };
      },
      git: async (operation, _share, _path, body) => this.git(operation, body),
      read: async (_share, path, { known, limit = Infinity, progress } = {}) => {
        const { version, size, kind } = this.entry(path);
        if (kind === 'directory') this.fail('is_directory');
        if (known === version) return null;
        if (size > limit) throw new RemoteTooLargeError(size);
        progress?.(size);
        return { data: new Blob([this.text(path)!]), version };
      },
      save: async (_share, path, into, { progress, signal } = {}) => {
        await new Blob([this.text(path)!]).stream().pipeTo(into, { signal });
        progress?.(this.entry(path).size);
      },
      write: async (_share, path, data, version, { progress, signal } = {}) => {
        if (signal?.aborted) this.fail('cancelled');
        if (version === null) this.free(path);
        else this.check(path, version);
        progress?.(data.size);
        this.put(path, await data.text());
        return { ...this.entry(path), updatedAt: '' };
      },
      makeDirectory: async (_share, path) => {
        this.free(path);
        this.put(path, null);
        return { ...this.entry(path), updatedAt: '' };
      },
      move: async (_share, path, version, to) => {
        this.check(path, version);
        if (!sameName(path, to)) this.free(to);
        this.transplant(path, to, true);
        return { ...this.entry(to), updatedAt: '' };
      },
      copy: async (_share, path, version, to) => {
        this.check(path, version);
        this.free(to);
        this.transplant(path, to, false);
        return { ...this.entry(to), updatedAt: '' };
      },
      remove: async (_share, path, version) => {
        this.check(path, version);
        for (const item of this.inside(path)) this.items.delete(item);
      },
      summary: async (_share, path) => {
        const inner = this.inside(path).filter(item => item !== path);
        return {
          items: inner.length,
          bytes: inner.reduce((sum, item) => sum + (this.text(item)?.length ?? 0), 0),
          locked: inner.some(item => this.items.get(item)?.blocked === 'locked')
        };
      }
    };
    return Object.fromEntries(
      Object.entries(methods).map(([name, method]) => [
        name,
        async (...args: never[]) => {
          if (!this.reachable) this.fail('offline');
          return (method as (...values: never[]) => unknown)(...args);
        }
      ])
    );
  }

  private transplant(path: string, to: string, move: boolean): void {
    for (const item of this.inside(path)) {
      const { data } = this.items.get(item)!;
      if (move) this.items.delete(item);
      this.put(to + item.slice(path.length), data);
    }
  }
}

/** 顶替 `openRemoteFolderStore`，用法：`vi.mock('…/remote-folder-store', () => ({ openRemoteFolderStore }))`。 */
let current: FakeRemote | undefined;
export function useFakeRemote(files?: Readonly<Record<string, string | null>>): FakeRemote {
  current = new FakeRemote(files);
  return current;
}
export const openRemoteFolderStore = async ({
  databaseName
}: RemoteFolderAccess & { databaseName: string }): Promise<RemoteFolderStore> => current!.store(databaseName);

/** 本地磁盘的用例用：没有登记任何电脑，也没有打开任何远程文件夹。 */
export const NO_REMOTE_FOLDERS = [
  {
    provide: RemoteVolumes,
    useValue: { volumes: signal([]), network: () => null, nodeAt: () => null, expected: () => null }
  },
  { provide: RemoteFiles, useValue: {} }
];

/** 内存里的偏好，读写都是响应式的。 */
export function fakePreferences(initial: Readonly<Record<string, unknown>> = {}) {
  const values = signal<ReadonlyMap<string, unknown>>(new Map(Object.entries(initial)));
  const read = (key: string, guard: (value: unknown) => boolean): unknown => {
    const value = values().get(key);
    return guard(value) ? value : undefined;
  };
  return {
    provide: Preferences,
    useValue: {
      ready: Promise.resolve(),
      get: read,
      set: async (key: string, value: unknown) => values.update(all => new Map(all).set(key, value)),
      update: async (key: string, guard: (value: unknown) => boolean, updater: (value: unknown) => unknown) => {
        const next = updater(read(key, guard));
        values.update(all => new Map(all).set(key, next));
      }
    }
  };
}
