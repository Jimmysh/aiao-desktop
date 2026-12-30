import { I18N } from '@aiao/rx-i18n-angular';
import { DestroyRef, Service, computed, effect, inject, signal, untracked } from '@angular/core';
import { Subject } from 'rxjs';

import { DesktopData } from '../data/desktop-data';
import { loadDesktopSqlite, localOptions } from '../data/desktop-database';
import { Preferences } from '../data/preferences';
import { VOLUMES, parentOf, uniqueName, type DiskPath } from '../disk/disk-path';
import { DiskError, type DiskErrorCode } from '../disk/disk-store';
import type { FsNode } from '../disk/disk-tree';
import { GatewayConnections } from '../services/gateway-connections';
import { GatewayPairings } from '../services/gateway-pairings';
import { RemoteTargets, type RemoteTarget } from '../services/remote-targets';
import { RemoteComputer, type RemoteComputerState } from './remote-computer';
import { RemoteFolderError, type RemoteFolderAccess, type RemoteFolderProblem } from './remote-folder-client';
import type { RemoteShare } from './remote-folder-protocol';
import type { RemoteFolderStore, RemoteFolderView } from './remote-folder-store';
import { RemoteGit } from './remote-git';
import { computerNode, expectedFile, folderNodes, plainFolder, volumeNode, type UnsentFile } from './remote-nodes';

export const REMOTE_VOLUMES_KEY = 'remote.volumes.v1';
/** 关掉之后还留着这么多层的内容，返回时不用从空白开始。 */
const MAX_KEPT_VIEWS = 64;

interface Mount {
  readonly name: string;
  readonly target: string;
  readonly share: string;
  /** 上次连上时的权限；断线时按它显示。 */
  readonly writable: boolean;
}

/** 「网络」里的一台电脑。`denied`：登记时没有勾选「文件管理」。 */
export interface RemoteComputerInfo {
  readonly target: RemoteTarget;
  readonly name: string;
  readonly state: RemoteComputerState | 'denied';
  readonly shares: readonly RemoteShare[];
}

/** 已经打开的一个共享文件夹。 */
export interface RemoteVolume extends Mount {
  readonly computer: string;
  readonly online: boolean;
}

/** 网关和桌面给的原因，加上只在桌面这边出现的几种。 */
export type RemoteProblem = RemoteFolderProblem | 'unsent' | 'linked' | 'trash';

const CODES: Partial<Record<RemoteProblem, DiskErrorCode>> = {
  missing: 'ENOENT',
  exists: 'EEXIST',
  is_directory: 'EISDIR',
  not_directory: 'ENOTDIR'
};

export class RemoteDiskError extends DiskError {
  constructor(
    readonly problem: RemoteProblem,
    path: DiskPath,
    message: string
  ) {
    super(CODES[problem] ?? 'EACCES', path, message);
    this.name = 'RemoteDiskError';
  }
}

export interface RemoteLocation {
  readonly volume: RemoteVolume;
  readonly machine: RemoteComputer;
  readonly share: string;
  /** 共享里的相对路径；空串是共享文件夹本身。 */
  readonly path: string;
}

interface FolderView {
  readonly nodes?: readonly FsNode[];
  readonly problem?: RemoteFolderProblem;
}

const present = (value: unknown): value is unknown => value !== undefined;
const isMount = (value: unknown): value is Mount => {
  const { name, target, share, writable } = (value ?? {}) as Partial<Mount>;
  return (
    [name, target, share].every(text => typeof text === 'string' && text !== '') &&
    !name!.includes('/') &&
    typeof writable === 'boolean'
  );
};
const readMounts = (value: unknown): readonly Mount[] => (Array.isArray(value) ? value.filter(isMount) : []);
const same = <T>(a: T, b: T): boolean => JSON.stringify(a) === JSON.stringify(b);
const keyOf = (path: DiskPath): string => path.join('/');

/** 名称可以重复登记，在「网络」里按 Finder 的办法加序号。 */
function unique<T>(items: readonly T[], nameOf: (item: T) => string): readonly (readonly [T, string])[] {
  const names: string[] = [];
  return items.map(item => {
    /* `/` 在路径里是分隔符。 */
    const name = uniqueName(names, nameOf(item).replaceAll('/', ':'));
    names.push(name);
    return [item, name] as const;
  });
}

/**
 * 远程文件夹（ADESK-US-219、ADESK-US-223）：登记过的电脑、打开着的共享文件夹，和正在看的每一层。
 * 每台电脑一个独立的本地库，不动桌面的主库。读写由 `RemoteFiles` 承担。
 */
@Service({ autoProvided: false })
export class RemoteVolumes {
  private readonly preferences = inject(Preferences);
  private readonly targets = inject(RemoteTargets);
  private readonly gateways = inject(GatewayConnections);
  private readonly pairings = inject(GatewayPairings);
  private readonly data = inject(DesktopData);
  private readonly runtime = inject(I18N);
  private readonly machines = signal<ReadonlyMap<string, RemoteComputer>>(new Map());
  private readonly mounts = computed(() => readMounts(this.preferences.get(REMOTE_VOLUMES_KEY, present)), {
    equal: same
  });
  /** 登记读不懂时为 `null`，由设置里的登记界面去说；不能当作全部删除了。 */
  private readonly registered = computed<readonly RemoteTarget[] | null>(
    () => {
      try {
        return this.targets.entries();
      } catch {
        return null;
      }
    },
    { equal: same }
  );
  private readonly unsentState = signal<ReadonlyMap<string, readonly UnsentFile[]>>(new Map());
  private readonly raw = new Map<string, { readonly dir: DiskPath; readonly view: RemoteFolderView }>();
  private readonly views = signal<ReadonlyMap<string, FolderView>>(new Map());
  private readonly open = new Map<string, { readonly machine: RemoteComputer; uses: number; stop(): void }>();
  private readonly onlineTargets = new Subject<string>();
  /** 正在关闭的本地库；关完才能重新打开同一个。 */
  private readonly closing = new Map<string, Promise<void>>();

  readonly computers = computed<readonly RemoteComputerInfo[]>(() =>
    unique(this.registered() ?? [], target => target.name).map(([target, name]) => {
      const machine = this.machines().get(target.id);
      const state = target.capabilities.includes('files') ? (machine?.state() ?? 'offline') : 'denied';
      return { target, name, state, shares: machine?.shares() ?? [] };
    })
  );
  readonly volumes = computed<readonly RemoteVolume[]>(
    () => {
      const computers = new Map(this.computers().map(computer => [computer.target.id, computer]));
      return this.mounts().flatMap(mount => {
        const computer = computers.get(mount.target);
        if (!computer) return [];
        const shared = computer.shares.find(share => share.id === mount.share);
        const online = computer.state === 'online';
        return [{ ...mount, computer: computer.name, online, writable: shared?.writable ?? mount.writable }];
      });
    },
    { equal: same }
  );
  /** 一台电脑刚连上，发出它的登记标识。 */
  readonly online$ = this.onlineTargets.asObservable();

  constructor() {
    effect(() => {
      const wanted = (this.registered() ?? []).filter(target => target.capabilities.includes('files'));
      const connected = new Set(
        this.gateways
          .status()
          .filter(({ state }) => state === 'connected')
          .map(({ address }) => address)
      );
      untracked(() => this.sync(wanted, connected));
    });
    effect(() => {
      this.volumes();
      this.unsentState();
      untracked(() => this.publish([...this.raw.keys()]));
    });
    effect(() => {
      const registered = this.registered();
      if (!registered) return;
      const known = new Set(registered.map(({ id }) => id));
      const orphaned = this.mounts().filter(({ target }) => !known.has(target));
      if (orphaned.length) void untracked(() => this.unmount(({ target }) => !known.has(target)));
    });
    effect(() => {
      const changed = this.volumes().filter(volume =>
        this.mounts().some(mount => mount.name === volume.name && mount.writable !== volume.writable)
      );
      const next = new Map(changed.map(({ name, writable }) => [name, writable]));
      if (next.size)
        void this.updateMounts(mounts =>
          mounts.map(mount => ({ ...mount, writable: next.get(mount.name) ?? mount.writable }))
        );
    });
    inject(DestroyRef).onDestroy(() => {
      for (const { stop } of this.open.values()) stop();
      for (const [id, machine] of this.machines()) this.close(id, machine);
    });
  }

  /** 「网络」和其中一台电脑的内容；没有这台电脑时为 `null`。 */
  network(name?: string): FsNode | null {
    const nodes = this.computers().map(({ name, target, shares }) => computerNode(name, target.id, shares));
    if (name !== undefined) return nodes.find(node => node.name === name) ?? null;
    return { ...plainFolder(['Network'], false), path: null, children: nodes };
  }

  nodeAt(path: DiskPath): FsNode | null {
    const volume = this.volumes().find(({ name }) => name === path[1]);
    if (path[0] !== VOLUMES || !volume) return null;
    const own = this.views().get(keyOf(path));
    const node = path.length === 2 ? volumeNode(volume.name, volume.writable) : this.listed(path);
    if (own && (!node || node.kind === 'folder'))
      return { ...(node ?? plainFolder(path, volume.writable)), children: own.nodes ?? [] };
    return node;
  }

  /** 还没列出来的文件；远程文件夹已经推出时为 `null`。 */
  expected(path: DiskPath): FsNode | null {
    const volume = this.volumes().find(({ name }) => name === path[1]);
    return volume && path.length > 2 ? expectedFile(path, volume.writable) : null;
  }

  /** 这一层现在的情况：还没读到过是 `loading`，读不到时是原因，正常时为 `null`。 */
  status(path: DiskPath): 'loading' | RemoteFolderProblem | null {
    if (!this.volumes().some(({ name }) => name === path[1])) return 'missing';
    const view = this.views().get(keyOf(path));
    return view ? (view.problem ?? null) : 'loading';
  }

  /** 看着一个文件夹，它变了界面就跟着变；返回的函数结束。在 effect 里调用时，挂载变化会让 effect 重新执行。 */
  observe(path: DiskPath): () => void {
    const mount = this.mounts().find(({ name }) => name === path[1]);
    const machine = mount && this.machines().get(mount.target);
    if (path[0] !== VOLUMES || !mount || !machine) return () => undefined;
    const key = keyOf(path);
    const current = this.open.get(key);
    const folder = current ?? {
      machine,
      uses: 0,
      stop: untracked(() =>
        machine.watch(mount.share, path.slice(2).join('/'), view => this.received(path, mount, view))
      )
    };
    folder.uses++;
    this.open.set(key, folder);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--folder.uses || this.open.get(key) !== folder) return;
      this.open.delete(key);
      folder.stop();
      this.trim();
    };
  }

  /** 在注入上下文里调用：一直看着 `paths` 给出的文件夹，直到使用它的组件销毁。 */
  follow(paths: () => readonly DiskPath[]): void {
    let stops: readonly (() => void)[] = [];
    effect(() => {
      /* 先开始新的再停旧的：前后都要看的文件夹不会中断。 */
      const next = paths().map(path => this.observe(path));
      for (const stop of stops) stop();
      stops = next;
    });
    inject(DestroyRef).onDestroy(() => {
      for (const stop of stops) stop();
    });
  }

  /** 打开一个共享文件夹，返回它的位置；已经打开过的直接返回。 */
  async mount(target: string, share: string): Promise<DiskPath> {
    const existing = this.mounts().find(mount => mount.target === target && mount.share === share);
    if (existing) return [VOLUMES, existing.name];
    const shared = this.computers()
      .find(computer => computer.target.id === target)
      ?.shares.find(({ id }) => id === share);
    if (!shared) throw this.error('missing', [VOLUMES]);
    let mounted = '';
    await this.updateMounts(mounts => {
      const other = mounts.find(mount => mount.target === target && mount.share === share);
      if (other) {
        mounted = other.name;
        return mounts;
      }
      mounted = uniqueName(
        mounts.map(({ name }) => name),
        shared.name
      );
      return [...mounts, { name: mounted, target, share, writable: shared.writable }];
    });
    return [VOLUMES, mounted];
  }

  /** 推出：从桌面上去掉，并清掉本地缓存和没有上传的内容。远程的文件不变。 */
  eject(name: string): Promise<void> {
    return this.unmount(mount => mount.name === name);
  }

  /** 一个打开着的文件夹里还没传过去的文件。 */
  unsentIn(name: string): readonly UnsentFile[] {
    const volume = this.mounts().find(mount => mount.name === name);
    return (this.unsentState().get(volume?.target ?? '') ?? []).filter(({ share }) => share === volume?.share);
  }

  /** 一台电脑上还没传过去的文件；删除登记之前提醒用。 */
  unsentOn(target: string): number {
    return this.unsentState().get(target)?.length ?? 0;
  }

  /** 最近一次拿到这台电脑内容的时刻。 */
  seenAt(target: string): Date | null {
    try {
      const time = Number(localStorage.getItem(`remote-folder-seen:${target}`));
      return time > 0 ? new Date(time) : null;
    } catch {
      return null;
    }
  }

  /** 要读写的位置；没有打开这个文件夹时抛出。 */
  locate(path: DiskPath): RemoteLocation {
    const volume = untracked(this.volumes).find(({ name }) => name === path[1]);
    const machine = volume && untracked(this.machines).get(volume.target);
    if (path[0] !== VOLUMES || !volume || !machine) throw this.error('missing', path);
    return { volume, machine, share: volume.share, path: path.slice(2).join('/') };
  }

  /** 对这个文件夹所在的仓库执行 Git 操作。 */
  git(path: DiskPath): RemoteGit {
    const at = this.locate(path);
    return new RemoteGit(at.machine.client, at.share, at.path);
  }

  /** 读一遍这台电脑还没传过去的内容，让列表标出来。 */
  async readUnsent(target: string): Promise<readonly UnsentFile[]> {
    const machine = untracked(this.machines).get(target);
    if (!machine) return [];
    const contents = await (await machine.store()).unsent();
    const files = contents.map(({ id, share, path, state, data }): UnsentFile => ({
      id,
      share,
      path,
      state: state === 'conflict' ? 'conflict' : 'pending',
      size: data.size
    }));
    this.unsentState.update(all => new Map(all).set(target, files));
    return files;
  }

  machine(target: string): RemoteComputer | undefined {
    return untracked(this.machines).get(target);
  }

  error(problem: RemoteProblem, path: DiskPath): RemoteDiskError {
    return new RemoteDiskError(problem, path, this.runtime.t(`error.remoteFolder.${problem}`));
  }

  /** 把接口的错误换成给人看的说明；别的错误原样返回。 */
  describe(error: unknown, path: DiskPath): unknown {
    return error instanceof RemoteFolderError ? this.error(error.problem, path) : error;
  }

  private listed(path: DiskPath): FsNode | null {
    return (
      this.views()
        .get(keyOf(parentOf(path)))
        ?.nodes?.find(node => node.name === path.at(-1)) ?? null
    );
  }

  private received(dir: DiskPath, mount: Mount, view: RemoteFolderView): void {
    const key = keyOf(dir);
    this.raw.delete(key);
    this.raw.set(key, { dir, view });
    this.publish([key]);
    if (!('problem' in view) && this.machine(mount.target)?.state() === 'online')
      try {
        localStorage.setItem(`remote-folder-seen:${mount.target}`, String(Date.now()));
      } catch {
        // 记不下来只是少显示一个时间。
      }
  }

  private publish(keys: readonly string[]): void {
    if (!keys.length) return;
    const volumes = new Map(untracked(this.volumes).map(volume => [volume.name, volume]));
    const next = new Map(untracked(this.views));
    for (const key of keys) {
      const { dir, view } = this.raw.get(key)!;
      const volume = volumes.get(dir[1]);
      if (!volume) next.delete(key);
      else if ('problem' in view) next.set(key, { problem: view.problem });
      else {
        const folder = dir.slice(2).join('/');
        const unsent = untracked(() => this.unsentIn(volume.name)).filter(
          file => file.path.slice(0, Math.max(0, file.path.lastIndexOf('/'))) === folder
        );
        next.set(key, { nodes: folderNodes(view.entries, dir, volume.writable, unsent) });
      }
    }
    this.views.set(next);
  }

  private trim(): void {
    for (const key of this.raw.keys()) {
      if (this.raw.size <= MAX_KEPT_VIEWS) break;
      if (this.open.has(key)) continue;
      this.raw.delete(key);
      this.views.update(views => new Map([...views].filter(([other]) => other !== key)));
    }
  }

  private sync(wanted: readonly RemoteTarget[], connected: ReadonlySet<string>): void {
    const current = this.machines();
    const next = new Map<string, RemoteComputer>();
    for (const { id, address } of wanted) {
      const known = current.get(id);
      const machine = known?.origin === address ? known : this.computer(id, address);
      if (connected.has(address)) machine.connect();
      next.set(id, machine);
    }
    if (next.size !== current.size || [...next].some(([id, machine]) => current.get(id) !== machine))
      this.machines.set(next);
    for (const [id, machine] of current) if (next.get(id) !== machine) this.close(id, machine);
  }

  private close(id: string, machine: RemoteComputer): void {
    for (const [key, folder] of this.open)
      if (folder.machine === machine) {
        folder.stop();
        this.open.delete(key);
      }
    const done = Promise.all([this.closing.get(id), machine.close()]).then(
      () => undefined,
      (error: unknown) => console.warn('A remote folder cache could not be closed', error)
    );
    this.closing.set(id, done);
  }

  private computer(id: string, address: string): RemoteComputer {
    return new RemoteComputer(address, {
      join: listener => this.gateways.join(address, '', 'folders', listener),
      openStore: access => this.openStore(id, access),
      held: () => untracked(() => this.pairings.held(address)),
      online: () => this.onlineTargets.next(id)
    });
  }

  private async openStore(id: string, access: RemoteFolderAccess): Promise<RemoteFolderStore> {
    await Promise.all([this.data.ready, this.closing.get(id)]);
    const { openRemoteFolderStore } = await import('./remote-folder-store');
    const store = await openRemoteFolderStore({
      /* SQLite 在浏览器里的文件名（含版本后缀）最长 56 个字节，整个标识放不下。 */
      databaseName: `${this.data.locationGuard.location.databaseName}-remote-${id.slice(0, 8)}`,
      origin: access.origin,
      headers: () => access.headers(),
      sqlite: async () => {
        const [{ AiaoRxAdapterSqlite }, options] = await Promise.all([
          loadDesktopSqlite(),
          localOptions(new URL('.', document.baseURI).pathname, {})
        ]);
        return { adapter: AiaoRxAdapterSqlite, options };
      }
    });
    queueMicrotask(() => void this.readUnsent(id).catch(() => undefined));
    return store;
  }

  private updateMounts(update: (mounts: readonly Mount[]) => readonly Mount[]): Promise<void> {
    return this.preferences.update(REMOTE_VOLUMES_KEY, present, value => update(readMounts(value)));
  }

  private async unmount(matches: (mount: Mount) => boolean): Promise<void> {
    const removed = this.mounts().filter(matches);
    const stores = removed.map(async ({ target, share }) => {
      const machine = this.machine(target) ?? this.computer(target, '');
      const store = await machine.store();
      await store.clear(share);
      if (this.machine(target)) await this.readUnsent(target);
      else await machine.close();
    });
    await this.updateMounts(mounts => mounts.filter(mount => !matches(mount)));
    for (const [key, { dir }] of this.raw)
      if (removed.some(({ name }) => name === dir[1])) {
        this.raw.delete(key);
        this.open.get(key)?.stop();
        this.open.delete(key);
      }
    this.views.update(views => new Map([...views].filter(([key]) => this.raw.has(key))));
    await Promise.all(stores);
  }
}
