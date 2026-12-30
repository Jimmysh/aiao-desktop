import { FOLDER_KIND, fileKind, formatSize } from '../disk/disk-kinds';
import { VOLUMES, type DiskPath } from '../disk/disk-path';
import type { FsNode } from '../disk/disk-tree';
import type { RemoteEntry, RemoteShare } from './remote-folder-protocol';

/** 断线时保存、还没传过去的一个文件；`id` 只在本机有意义，核对时代替远程的版本。 */
export interface UnsentFile {
  readonly id: string;
  readonly share: string;
  readonly path: string;
  readonly state: 'pending' | 'conflict';
  readonly size: number;
}

/** 本机存的那一份的版本写法；网关给的版本里没有这个前缀。 */
const LOCAL = 'local-';
export const localVersion = (id: string): string => LOCAL + id;
export const localIdOf = (version: string): string | null =>
  version.startsWith(LOCAL) ? version.slice(LOCAL.length) : null;

const byName = (a: FsNode, b: FsNode): number => a.name.localeCompare(b.name, undefined, { numeric: true });

function fileNode(name: string, path: DiskPath, bytes: number, remote: FsNode['remote'], date?: Date): FsNode {
  const { kind, icon } = fileKind(name);
  return {
    name,
    path,
    kind: 'file',
    icon,
    k: kind,
    /* 读不到内容的文件，网关也不说大小。 */
    ...(!remote?.blocked && { bytes, size: formatSize(bytes) }),
    hidden: name.startsWith('.'),
    ...(date && { date }),
    remote
  };
}

function folderNode(name: string, path: DiskPath | null, remote: FsNode['remote'], date?: Date): FsNode {
  return {
    name,
    path,
    kind: 'folder',
    icon: FOLDER_KIND.icon,
    k: FOLDER_KIND.kind,
    hidden: name.startsWith('.'),
    children: [],
    ...(date && { date }),
    remote
  };
}

/** 远程的 `.app` 当作普通文件夹：不能在这台桌面上启动。 */
function entryNode(entry: RemoteEntry, dir: DiskPath, writable: boolean, unsent?: UnsentFile): FsNode {
  const path = [...dir, entry.name];
  const date = new Date(entry.modified);
  const info = { writable, blocked: entry.blocked };
  if (entry.kind === 'directory') return folderNode(entry.name, path, info, date);
  const version = unsent ? localVersion(unsent.id) : entry.version;
  const remote = { ...info, version, ...(unsent && { unsent: unsent.state }) };
  return fileNode(entry.name, path, unsent?.size ?? entry.size, remote, date);
}

/** 一层文件夹：远程的条目，加上在这里新建、还没传过去的文件。 */
export function folderNodes(
  entries: readonly RemoteEntry[],
  dir: DiskPath,
  writable: boolean,
  unsent: readonly UnsentFile[]
): readonly FsNode[] {
  const waiting = new Map(unsent.map(file => [file.path.slice(file.path.lastIndexOf('/') + 1), file]));
  const nodes = entries.map(entry => {
    const file = waiting.get(entry.name);
    waiting.delete(entry.name);
    return entryNode(entry, dir, writable, file);
  });
  for (const [name, file] of waiting)
    nodes.push(
      fileNode(name, [...dir, name], file.size, {
        writable,
        blocked: null,
        version: localVersion(file.id),
        unsent: file.state
      })
    );
  return nodes.sort(byName);
}

/** 只知道它是文件夹、上一级还没读过时用。 */
export const plainFolder = (path: DiskPath, writable: boolean): FsNode =>
  folderNode(path.at(-1) ?? VOLUMES, path, { writable, blocked: null });

export const expectedFile = (path: DiskPath, writable: boolean): FsNode =>
  fileNode(path.at(-1)!, path, 0, { writable, blocked: null });

export const volumeNode = (name: string, writable: boolean): FsNode => ({
  ...folderNode(name, [VOLUMES, name], { writable, blocked: null }),
  icon: 'f-hd'
});

export const computerNode = (name: string, target: string, shares: readonly RemoteShare[]): FsNode => ({
  ...folderNode(name, null, { writable: false, blocked: null, target }),
  icon: 'f-hd',
  children: shares.map(share =>
    folderNode(share.name, null, { writable: share.writable, blocked: null, target, share: share.id })
  )
});
