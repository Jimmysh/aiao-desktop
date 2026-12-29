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
