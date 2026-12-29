export interface SharedFolder {
  id: string;
  name: string;
  writable: boolean;
}

export interface SharedFolders {
  list(): SharedFolder[];
  /** 整份换掉清单；移除或改成只读的文件夹，正在进行的读写立刻中止。 */
  set(entries: readonly (SharedFolder & { path: string })[]): void;
}

export function createShared(): SharedFolders;
export function sharedFromEnvironment(env: NodeJS.ProcessEnv): Promise<SharedFolders | undefined>;
