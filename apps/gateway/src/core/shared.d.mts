export interface SharedFolder {
  id: string;
  name: string;
  writable: boolean;
}

export interface SharedFolders {
  list(): SharedFolder[];
  /** 整份换掉清单；移除或改成只读的文件夹，正在进行的读写立刻中止。 */
  set(entries: readonly (SharedFolder & { path: string })[]): void;
  dav: {
    /** 空的是关闭；换掉以后旧密码立即失效，正在进行的请求也中止。 */
    setPassword(password: string | undefined): void;
  };
}

export function createShared(): SharedFolders;
export function sharedFromEnvironment(env: NodeJS.ProcessEnv): Promise<SharedFolders | undefined>;
