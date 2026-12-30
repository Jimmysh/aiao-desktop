export type FolderProblem = 'invalid' | 'missing' | 'not_directory' | 'forbidden' | 'privacy' | 'permission';

/** 不能共享时抛出的错误；`path` 是真实路径，只有确定了位置之后才有。 */
export interface FolderFailure extends Error {
  code: FolderProblem;
  reason?: 'root' | 'home' | 'library' | 'system' | 'locked';
  path?: string;
}

export function inspectFolder(path: string, home?: string): Promise<{ id: string; path: string; name: string }>;
