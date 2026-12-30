/** 单个文件超过它就不留本地副本；断线时看不了，也不能离线保存。 */
export const MAX_STORED_FILE = 32 * 1024 * 1024;

/** 网关共享文件夹接口（v1）在桌面一侧的形状。说明见 `apps/gateway/SHARED-FOLDERS.md`。 */

export type RemoteBlocked = 'locked' | 'outside' | 'missing' | 'special';

export interface RemoteShare {
  readonly id: string;
  readonly name: string;
  readonly writable: boolean;
}

export interface RemoteEntry {
  readonly id: string;
  readonly share: string;
  /** 所在文件夹在共享里的相对路径；空串是共享文件夹本身。 */
  readonly parent: string;
  readonly name: string;
  readonly path: string;
  readonly kind: 'file' | 'directory' | 'other';
  readonly size: number;
  readonly modified: number;
  readonly version: string;
  readonly link: boolean;
  readonly blocked: RemoteBlocked | null;
}

export interface RemoteTreeFile {
  readonly path: string;
  readonly size: number;
  readonly version: string;
}

/** 编辑器一次要载入的全部文件（ADESK-US-224）。 */
export interface RemoteTree {
  /** 所在的 Git 仓库在共享里的相对路径；不是仓库，或那台电脑的 Git 用不了时为 `null`。 */
  readonly repository: string | null;
  /** 太多时为空，看 `count`。 */
  readonly files: readonly RemoteTreeFile[];
  readonly count: number;
  readonly bytes: number;
  readonly largest: { readonly path: string; readonly size: number } | null;
  /** 链接、凭据等没有列出来的个数；被 Git 忽略的不算。 */
  readonly skipped: number;
  /** 文件太多，没数完就停了。 */
  readonly partial: boolean;
}

const KINDS = new Set<unknown>(['file', 'directory', 'other']);
const BLOCKED = new Set<unknown>(['locked', 'outside', 'missing', 'special']);
const text = (value: unknown, limit = 4096): value is string => typeof value === 'string' && value.length <= limit;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** 网关给的内容照样核对：路径会用来拼本地显示的位置，不能让它跳出所在文件夹。 */
export function readEntry(value: unknown): (RemoteEntry & { updatedAt: string }) | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const { id, share, parent, name, path, kind, size, modified, updatedAt, version, link, blocked } = row;
  if (!text(id, 64) || !text(share, 64) || !text(parent) || !text(name, 1024) || !name || name.includes('/'))
    return null;
  if (path !== (parent ? `${parent}/${name}` : name) || !KINDS.has(kind) || !count(size)) return null;
  if (typeof modified !== 'number' || !text(updatedAt, 64) || !text(version, 128)) return null;
  if (blocked !== undefined && !BLOCKED.has(blocked)) return null;
  return {
    id,
    share,
    parent,
    name,
    path,
    kind: kind as RemoteEntry['kind'],
    size,
    modified,
    updatedAt,
    version,
    link: link === true,
    blocked: (blocked as RemoteBlocked | undefined) ?? null
  };
}

export function readShares(value: unknown): readonly RemoteShare[] | null {
  if (!Array.isArray(value)) return null;
  const shares: RemoteShare[] = [];
  for (const item of value as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const { id, name, writable } = item as Record<string, unknown>;
    if (!text(id, 64) || !text(name, 1024) || !name || name.includes('/')) return null;
    shares.push({ id, name, writable: writable === true });
  }
  return shares;
}

const inside = (path: unknown): path is string =>
  text(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

export function readTree(value: unknown): RemoteTree | null {
  const {
    repository,
    files,
    count: total,
    bytes,
    largest,
    skipped,
    partial
  } = (value ?? {}) as Record<string, unknown>;
  const row = (item: unknown) => (item ?? {}) as Record<string, unknown>;
  const at = repository === null ? null : row(repository)['path'];
  if (at !== null && !text(at)) return null;
  if (!count(total) || !count(bytes) || !count(skipped) || typeof partial !== 'boolean') return null;
  if (largest !== null && (!inside(row(largest)['path']) || !count(row(largest)['size']))) return null;
  if (!Array.isArray(files)) return null;
  const valid = (item: unknown) => {
    const { path, size, version } = row(item);
    return inside(path) && count(size) && text(version, 128);
  };
  if (!files.every(valid)) return null;
  return {
    repository: at,
    files: files as RemoteTreeFile[],
    count: total,
    bytes,
    largest: largest as RemoteTree['largest'],
    skipped,
    partial
  };
}
