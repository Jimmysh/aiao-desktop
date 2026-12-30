import type { OrbitValue } from '@aiao/orbit';
import { decodeBase64, type DesktopInteraction, type DesktopWorkspaceRequest } from '@aiao/orbit/desktop';
import type { I18nBinding } from '@aiao/rx-i18n-angular';
import { signal } from '@angular/core';

import { diffLines, linesOf } from '../apps/github/github-diff';
import { formatSize } from '../disk/disk-kinds';
import { uniqueName, type DiskPath } from '../disk/disk-path';
import { folderSnapshot } from '../services/desktop-folder-workspace';
import { assertGitPath, assertNoPathCollisions } from '../services/git/git-paths';
import { GIT_WORKBENCH_LIMITS as LIMITS } from '../services/git/git-protocol';
import { GIT_PROBLEMS, RemoteFolderError, RemoteTooLargeError } from './remote-folder-client';
import type { RemoteTree } from './remote-folder-protocol';
import type { RemoteLocation, RemoteVolumes } from './remote-volumes';
import { RemoteWorkspaceGit } from './remote-workspace-git';
import { SeenVersions } from './remote-workspace-seen';

type Bytes = Uint8Array<ArrayBuffer>;
type Save = Extract<DesktopWorkspaceRequest, { operation: 'save' }>;

/** 远程的一份内容和它的版本。 */
interface Held {
  readonly version: string;
  readonly bytes: Bytes;
}

export type ConflictChoice = 'cancel' | 'keepBoth' | 'replace';

/** 保存时发现远程也改过，等用户决定。 */
export interface WorkspaceConflict {
  readonly path: string;
  /** 远程现在的内容；已经删除时为 `null`。 */
  readonly theirs: Uint8Array | null;
  readonly mine: Uint8Array;
  /** 选「保留两份」时，远程那一份存成的文件名。 */
  readonly copy: string;
  readonly index: number;
  readonly total: number;
  answer(choice: ConflictChoice): void;
}

/** 同时读几个文件；浏览器对同一个地址也只开这么多连接。 */
const PARALLEL = 6;
/** 保留最近交给编辑器的几份：没收到上一次的结果时，编辑器会拿着更早的一份来保存。 */
const KEPT = 4;
/** 远程一直在变时，最多重试这么多次。 */
const ATTEMPTS = 5;
/** 读不到内容的文件不影响打开整个项目。 */
const UNREADABLE = new Set<unknown>(['locked', 'outside', 'permission', 'special']);

const problemOf = (error: unknown) => (error instanceof RemoteFolderError ? error.problem : null);
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const joined = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
const sameBytes = (a: Uint8Array | undefined, b: Uint8Array | undefined): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((byte, index) => byte === b[index]));

/** 每一行都以 CRLF 结尾的文本。 */
function windowsText(bytes: Uint8Array | undefined): boolean {
  if (!bytes || bytes.includes(0)) return false;
  let lines = 0;
  for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) {
    if (bytes[at - 1] !== 13) return false;
    lines++;
  }
  return lines > 0;
}

/** 编辑器改过的文本都换成 LF 结尾；原来是 CRLF 的换回去，不然改一行就等于改了整个文件。 */
function keepLineEndings(mine: Bytes, before: Uint8Array | undefined): Bytes {
  if (mine.includes(13) || !mine.includes(10) || !windowsText(before)) return mine;
  const result = new Uint8Array(mine.length + mine.reduce((count, byte) => count + Number(byte === 10), 0));
  let at = 0;
  for (const byte of mine) {
    if (byte === 10) result[at++] = 13;
    result[at++] = byte;
  }
  return result;
}

/** 说给用户听的原因，原样交给编辑器显示。 */
class WorkspaceError extends Error {}

function distance(before: Uint8Array, after: Uint8Array): number {
  const lines = (bytes: Uint8Array) => linesOf(new TextDecoder().decode(bytes));
  return diffLines(lines(before), lines(after)).filter(({ same }) => !same).length;
}

/** 编辑器打不开的名字：太长、含特殊字符，或只和别的文件差大小写。 */
function editable(paths: readonly string[]): ReadonlySet<string> {
  const found = new Set<string>();
  const folded = new Set<string>();
  for (const path of paths) {
    try {
      assertGitPath(path);
    } catch {
      continue;
    }
    const key = path.toLocaleLowerCase('en-US');
    if (folded.has(key)) continue;
    folded.add(key);
    found.add(path);
  }
  return found;
}

/**
 * 用 Aiao Code 打开的一个远程文件夹（ADESK-US-224）。编辑器一次拿走全部文件，保存时把全部文件交回来；
 * 这里找出用户真正改过的，带着读到的版本写回去。远程也改过的，先给用户看差异再决定。
 */
export class RemoteWorkspace {
  /** 桌面最近一次读到或写成的内容。 */
  private known = new Map<string, Held>();
  /** 编辑器手里的内容，按交给它的版本号存。保存时和它比，才知道哪些是用户改的。 */
  private readonly given = new Map<number, ReadonlyMap<string, Bytes>>();
  /** 重新载入时发现远程变过的文件，和变之前的内容；编辑器里没保存的编辑可能还是照着旧的改的。 */
  private readonly moved = new Map<string, Bytes | undefined>();
  private readonly seen: SeenVersions;
  private latest: ReadonlyMap<string, Bytes> = new Map();
  private git: RemoteWorkspaceGit | null = null;
  private loaded = false;
  /** 打开的文件夹在不在 Git 仓库里。 */
  readonly repository = signal(false);
  /** 有几个文件没有载入；被 Git 忽略的不算。 */
  readonly skipped = signal(0);
  readonly conflict = signal<WorkspaceConflict | null>(null);

  constructor(
    readonly projectId: string,
    readonly path: DiskPath,
    private readonly volumes: RemoteVolumes,
    private readonly i18n: Pick<I18nBinding, 't'>,
    /** 「保留两份」之后，让编辑器打开另一份。 */
    private readonly reveal: (path: string) => void
  ) {
    this.seen = new SeenVersions(projectId);
  }

  /** 启动编辑器之前先看能不能载入，并认出是不是仓库。 */
  async prepare(): Promise<void> {
    try {
      await this.tree(this.volumes.locate(this.path));
    } catch (error) {
      throw this.explain(error);
    }
  }

  async call(request: DesktopWorkspaceRequest, interaction?: DesktopInteraction): Promise<OrbitValue> {
    try {
      const result = await this.operate(request, this.volumes.locate(this.path), interaction);
      return result as OrbitValue;
    } catch (error) {
      throw this.explain(error);
    }
  }

  private operate(
    request: DesktopWorkspaceRequest,
    at: RemoteLocation,
    interaction?: DesktopInteraction
  ): Promise<unknown> {
    switch (request.operation) {
      case 'open':
        return this.load(at, interaction?.signal);
      case 'save':
        return this.save(request, at, interaction);
      case 'remove':
        return this.remove(request.path, at);
      case 'rename':
      case 'move':
        return this.move(request.path, request.destination, at);
      case 'status':
        return this.repo().status(interaction?.signal);
      case 'stage':
        return this.repo().stage(request.paths);
      case 'unstage':
        return this.repo().unstage(request.paths);
      case 'readDiff':
        return this.repo()
          .diff(request.path, request.kind, interaction?.signal)
          .then(diff => ({ projectId: this.projectId, ...diff }));
      case 'discardWorking':
        return this.discard(request.path, at);
      case 'commit':
        return this.repo().commit(request.message);
      case 'history':
        return this.repo().history();
      case 'readHead':
        return Promise.resolve(null);
      default:
        return Promise.reject(this.say('remoteWorkspace.useFinder', { computer: at.volume.computer }));
    }
  }

  private async load(at: RemoteLocation, signal?: AbortSignal) {
    const tree = await this.tree(at, signal);
    const names = editable(tree.files.map(({ path }) => path));
    const wanted = tree.files.filter(({ path }) => names.has(path));
    let skipped = tree.skipped + tree.files.length - wanted.length;
    const contents = new Array<Held | null>(wanted.length);
    let next = 0;
    const worker = async () => {
      while (next < wanted.length) {
        const index = next++;
        const { path, version } = wanted[index];
        const held = this.known.get(path);
        contents[index] =
          held?.version === version ?
            held
          : await this.read(at, path, signal).catch((error: unknown) => {
              if (UNREADABLE.has(problemOf(error))) return null;
              throw error;
            });
      }
    };
    const read = await Promise.allSettled(Array.from({ length: PARALLEL }, worker));
    const failed = read.find(({ status }) => status === 'rejected');
    if (failed) throw (failed as PromiseRejectedResult).reason;
    const known = new Map<string, Held>();
    for (const [index, { path }] of wanted.entries()) {
      const held = contents[index];
      if (held) known.set(path, held);
      else skipped++;
    }
    /* 载入的途中可能又变大了。 */
    this.fits([...known].map(([path, { bytes }]) => ({ path, size: bytes.length })));
    this.compare(known);
    this.known = known;
    this.loaded = true;
    this.skipped.set(skipped);
    return this.give(new Map(Array.from(known, ([path, { bytes }]) => [path, bytes])));
  }

  /** 记下编辑器上次拿到之后又变过的文件。 */
  private compare(known: ReadonlyMap<string, Held>): void {
    for (const [path, { version, bytes }] of known) {
      const before = this.known.get(path);
      if (before?.version === version || sameBytes(before?.bytes, bytes) || this.moved.has(path)) continue;
      if (this.loaded) this.moved.set(path, before?.bytes ?? new Uint8Array());
      else if (this.seen.stale(path, version)) this.moved.set(path, undefined);
    }
    for (const path of this.moved.keys()) if (!known.has(path)) this.moved.delete(path);
  }

  /** 保存的内容更像是照着旧的那一份改的；分不清时也算，宁可多问一次。 */
  private outdated(path: string, mine: Bytes): boolean {
    if (!this.moved.has(path)) return false;
    const old = this.moved.get(path);
    const now = this.known.get(path)?.bytes;
    return !old || !now || distance(old, mine) <= distance(now, mine);
  }

  private async save(request: Save, at: RemoteLocation, interaction?: DesktopInteraction) {
    const base = this.given.get(request.expectedRevision);
    if (!base) throw this.say('remoteWorkspace.stale');
    const next = new Map(base);
    const changed: [path: string, mine: Bytes, before: Bytes | undefined][] = [];
    for (const { path, base64 } of request.files) {
      const edited = decodeBase64(base64);
      if (sameBytes(base.get(path), edited)) continue;
      next.set(path, edited);
      const written = (bytes: Bytes) => keepLineEndings(bytes, this.known.get(path)?.bytes);
      const before = base.get(path);
      changed.push([path, written(edited), before && written(before)]);
    }
    const removed = (request.removedPaths ?? []).filter(path => next.delete(path));
    if (!changed.length && !removed.length) return this.give(next);
    if (!at.volume.writable) throw new RemoteFolderError('read_only');
    assertNoPathCollisions([...next.keys()]);
    this.fits(
      Array.from(next, ([path, bytes]) => ({ path, size: bytes.length })),
      true
    );
    interaction?.prepareSave?.()();
    const copies: string[] = [];
    try {
      const conflicts: { path: string; mine: Bytes; theirs: Held | null }[] = [];
      for (const [path, mine, before] of changed) {
        const found =
          this.outdated(path, mine) ? (this.known.get(path) ?? null) : await this.put(at, path, mine, before);
        if (found !== undefined) conflicts.push({ path, mine, theirs: found });
      }
      for (const path of removed) await this.erase(at, path);
      for (const [index, conflict] of conflicts.entries()) {
        const copy = await this.settle(at, conflict, { index: index + 1, total: conflicts.length }, interaction);
        if (copy) copies.push(copy);
      }
    } finally {
      this.remember();
      at.machine.refresh();
    }
    if (copies.length) this.reveal(copies[0]);
    return this.give(next);
  }

  /**
   * 带着读到的版本写一个文件。远程的内容也变了就不写，返回远程现在的那一份（删掉了是 `null`）；写好了返回 `undefined`。
   * `base` 是用户改之前看到的内容。
   */
  private async put(
    at: RemoteLocation,
    path: string,
    mine: Bytes,
    base: Bytes | undefined
  ): Promise<Held | null | undefined> {
    for (let attempt = 0; ; attempt++) {
      const held = this.known.get(path);
      /* 上次已经写进去了，只是编辑器没收到结果。 */
      if (held && sameBytes(held.bytes, mine)) return this.finish(path);
      try {
        const { client } = at.machine;
        const full = joined(at.path, path);
        const { version } = await client.write(at.share, full, new Blob([mine]), held?.version ?? null);
        this.known.set(path, { version, bytes: mine });
        return this.finish(path);
      } catch (error) {
        const problem = problemOf(error);
        if (attempt === ATTEMPTS || !['conflict', 'exists', 'missing'].includes(problem ?? '')) throw error;
        if (problem === 'missing' && !held) {
          await this.makeFolders(at, folderOf(path));
          continue;
        }
        const theirs = await this.read(at, path);
        if (theirs) this.known.set(path, theirs);
        else this.known.delete(path);
        /* 只有修改时间或权限变了，内容还是用户看到的那一份。 */
        if (sameBytes(theirs?.bytes, base) || sameBytes(theirs?.bytes, mine)) continue;
        return theirs;
      }
    }
  }

  private finish(path: string): undefined {
    this.moved.delete(path);
    return undefined;
  }

  /** 让用户决定一个冲突，直到写好或取消；选「保留两份」时返回另一份的路径。 */
  private async settle(
    at: RemoteLocation,
    { path, mine, theirs }: { readonly path: string; readonly mine: Bytes; readonly theirs: Held | null },
    position: { readonly index: number; readonly total: number },
    interaction?: DesktopInteraction
  ): Promise<string | undefined> {
    let copied: string | undefined;
    let current: Held | null | undefined = theirs;
    while (current !== undefined) {
      const copy = this.copyName(at, path);
      const { bytes = null } = current ?? {};
      const choice = await this.ask({ ...position, path, mine, theirs: bytes, copy: nameOf(copy) }, interaction);
      if (choice === 'cancel') {
        if (!this.moved.has(path)) this.moved.set(path, undefined);
        throw this.say('remoteWorkspace.notSaved', { name: nameOf(path), computer: at.volume.computer });
      }
      if (choice === 'keepBoth' && current) {
        const { client } = at.machine;
        const entry = await client.copy(at.share, joined(at.path, path), current.version, joined(at.path, copy));
        this.known.set(copy, { version: entry.version, bytes: current.bytes });
        copied = copy;
      }
      current = await this.put(at, path, mine, current?.bytes);
    }
    return copied;
  }

  private async ask(
    conflict: Omit<WorkspaceConflict, 'answer'>,
    interaction?: DesktopInteraction
  ): Promise<ConflictChoice> {
    const { promise, resolve, reject } = Promise.withResolvers<ConflictChoice>();
    const stop = () => reject(new RemoteFolderError('cancelled'));
    interaction?.signal?.addEventListener('abort', stop, { once: true });
    this.conflict.set({ ...conflict, answer: resolve });
    try {
      return await (interaction ? interaction.waitForUser(promise) : promise);
    } finally {
      interaction?.signal?.removeEventListener('abort', stop);
      this.conflict.set(null);
    }
  }

  /** 另一份存在旁边，名字里写明来自哪台电脑。 */
  private copyName(at: RemoteLocation, path: string): string {
    const name = nameOf(path);
    const folder = folderOf(path);
    const dot = name.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    const computer = at.volume.computer.replace(/[\p{Cc}/\\:]/gu, '-').slice(0, 40);
    const names = [...this.known.keys()].filter(other => folderOf(other) === folder).map(nameOf);
    return joined(folder, uniqueName(names, `${stem} (${computer})${extension}`));
  }

  private async makeFolders(at: RemoteLocation, folder: string): Promise<void> {
    const parts = folder ? folder.split('/') : [];
    for (let depth = 1; depth <= parts.length; depth++)
      await at.machine.client
        .makeDirectory(at.share, joined(at.path, parts.slice(0, depth).join('/')))
        .catch((error: unknown) => {
          if (problemOf(error) !== 'exists') throw error;
        });
  }

  private async erase(at: RemoteLocation, path: string): Promise<void> {
    await at.machine.client.remove(at.share, joined(at.path, path), this.known.get(path)?.version);
    this.known.delete(path);
    this.moved.delete(path);
  }

  private async remove(path: string, at: RemoteLocation): Promise<null> {
    if (!this.known.has(path)) throw new RemoteFolderError('missing');
    await this.erase(at, path);
    return this.settled(at);
  }

  private async move(path: string, to: string, at: RemoteLocation): Promise<null> {
    const held = this.known.get(path);
    const { client } = at.machine;
    const run = () => client.move(at.share, joined(at.path, path), held?.version, joined(at.path, to));
    const { version } = await run().catch(async (error: unknown) => {
      if (problemOf(error) !== 'missing') throw error;
      await this.makeFolders(at, folderOf(to));
      return run();
    });
    /* 跟着改名，重新载入时才不会当成远程的新文件。 */
    const inner = [...this.known].filter(([other]) => other === path || other.startsWith(`${path}/`));
    for (const [other, { bytes, version: old }] of inner) {
      this.known.delete(other);
      this.known.set(to + other.slice(path.length), { bytes, version: held ? version : old });
    }
    return this.settled(at);
  }

  /** 编辑器只在没有未保存的内容时才改名、移动和删除，所以这时手里的都是新的。 */
  private settled(at: RemoteLocation): null {
    this.moved.clear();
    this.remember();
    at.machine.refresh();
    return null;
  }

  private async discard(path: string, at: RemoteLocation) {
    await this.repo()
      .discard(path)
      .catch((error: unknown) => {
        throw problemOf(error) === 'conflict' ?
            this.say('remoteWorkspace.notDiscarded', { name: nameOf(path) })
          : error;
      });
    const held = await this.read(at, path);
    const next = new Map(this.latest);
    if (held) {
      this.known.set(path, held);
      next.set(path, held.bytes);
    } else {
      this.known.delete(path);
      next.delete(path);
    }
    this.moved.delete(path);
    at.machine.refresh();
    return this.give(next);
  }

  private async tree(at: RemoteLocation, signal?: AbortSignal): Promise<RemoteTree> {
    const tree = await at.machine.client.tree(at.share, at.path, LIMITS.files, signal);
    if (tree.partial || tree.count > LIMITS.files)
      throw this.say(tree.partial ? 'remoteWorkspace.tooManyPartial' : 'remoteWorkspace.tooMany', {
        count: tree.count,
        limit: LIMITS.files
      });
    this.fits(tree.files);
    const root = tree.repository;
    /* 仓库的位置是真实路径；经链接打开时对不上，就不提供源代码管理。 */
    const inside = root !== null && (!root || at.path === root || at.path.startsWith(`${root}/`));
    this.repository.set(inside);
    this.git =
      inside ?
        new RemoteWorkspaceGit(
          this.volumes.git(this.path),
          root ? at.path.slice(root.length + 1) : at.path,
          path => this.known.get(path),
          () => this.say('remoteWorkspace.outsideStaged')
        )
      : null;
    return tree;
  }

  private repo(): RemoteWorkspaceGit {
    if (!this.git) throw new RemoteFolderError('not_repository');
    return this.git;
  }

  /** 编辑器的上限；打开时说明是哪一项超过，保存时说明没有保存。 */
  private fits(files: readonly { readonly path: string; readonly size: number }[], saving = false): void {
    const total = files.reduce((sum, { size }) => sum + size, 0);
    const largest = files.reduce<(typeof files)[number] | null>(
      (found, file) => (found && found.size >= file.size ? found : file),
      null
    );
    if (saving && (files.length > LIMITS.files || total > LIMITS.totalBytes || (largest?.size ?? 0) > LIMITS.fileBytes))
      throw this.say('remoteWorkspace.saveTooLarge', {
        files: LIMITS.files,
        file: formatSize(LIMITS.fileBytes),
        total: formatSize(LIMITS.totalBytes)
      });
    if (largest && largest.size > LIMITS.fileBytes) throw this.tooLarge(largest.path, largest.size);
    if (total > LIMITS.totalBytes)
      throw this.say('remoteWorkspace.tooLarge', { size: formatSize(total), limit: formatSize(LIMITS.totalBytes) });
  }

  private tooLarge(path: string, size: number): Error {
    const limit = formatSize(LIMITS.fileBytes);
    return this.say('remoteWorkspace.fileTooLarge', { name: path, size: formatSize(size), limit });
  }

  /** 读一个文件；已经不在了为 `null`。 */
  private async read(at: RemoteLocation, path: string, signal?: AbortSignal): Promise<Held | null> {
    try {
      const options = { signal, limit: LIMITS.fileBytes };
      const found = await at.machine.client.read(at.share, joined(at.path, path), options);
      return { version: found!.version, bytes: new Uint8Array(await found!.data.arrayBuffer()) };
    } catch (error) {
      if (error instanceof RemoteTooLargeError) throw this.tooLarge(path, error.size);
      if (problemOf(error) === 'missing') return null;
      throw error;
    }
  }

  private async give(files: ReadonlyMap<string, Bytes>) {
    const list = Array.from(files, ([path, bytes]) => ({ path, bytes }));
    const snapshot = await folderSnapshot(this.projectId, list);
    this.given.delete(snapshot.revision);
    this.given.set(snapshot.revision, files);
    for (const revision of this.given.keys()) {
      if (this.given.size <= KEPT) break;
      this.given.delete(revision);
    }
    this.latest = files;
    this.remember();
    return snapshot;
  }

  /** 还没确认过的不记，刷新之后保存它们时仍然要问。 */
  private remember(): void {
    const settled = [...this.known].filter(([path]) => !this.moved.has(path));
    this.seen.record(settled.map(([path, { version }]) => [path, version] as const));
  }

  private say(key: string, params?: Record<string, string | number>): Error {
    return new WorkspaceError(this.i18n.t(key, params));
  }

  /** 换成给人看的说明；不认识的错误里可能有地址和路径，不带给编辑器。 */
  private explain(error: unknown): Error {
    if (error instanceof WorkspaceError) return error;
    const problem = problemOf(error);
    if (problem && (GIT_PROBLEMS as readonly string[]).includes(problem))
      return new Error(this.i18n.t(`apps.finder.git.problem.${problem}`), { cause: error });
    if (problem) return this.volumes.error(problem, this.path);
    if (error instanceof Error && 'problem' in error) return error;
    console.error('The remote workspace request failed', error);
    return this.volumes.error('unavailable', this.path);
  }
}
