import { delimiter } from 'node:path';
import { sharedDav } from './shared-dav.mjs';
import { sharedFiles } from './shared-files.mjs';
import { inspectFolder, sharedFolders } from './shared-folders.mjs';
import { sharedGit } from './shared-git.mjs';
import { sharedHttp } from './shared-http.mjs';
import { sharedWatch } from './shared-watch.mjs';

/** 共享文件夹的整套能力：清单由本机的人管，网络侧只有读写接口和变化通知。 */
export function createShared(options) {
  const folders = sharedFolders();
  const files = sharedFiles(folders);
  return {
    list: folders.list,
    set: folders.set,
    http: sharedHttp({ folders, files, extra: sharedGit({ folders, files }, options) }),
    watch: send => sharedWatch({ folders, files }, send),
    /** 用 WebDAV 挂载；设了密码才开放。 */
    dav: sharedDav({ folders, files })
  };
}

/** 命令行版用环境变量共享：两个变量各是一串绝对路径，分隔符与 `PATH` 相同。都没设就不开这项能力。 */
export async function sharedFromEnvironment(env) {
  const { AIAO_SHARED_FOLDERS: readable, AIAO_SHARED_FOLDERS_WRITABLE: writable } = env;
  if (!readable && !writable) return undefined;
  const paths = [
    ...(writable ?? '').split(delimiter).map(path => ({ path, writable: true })),
    ...(readable ?? '').split(delimiter).map(path => ({ path, writable: false }))
  ].filter(({ path }) => path);
  const entries = [];
  for (const { path, writable } of paths) {
    try {
      entries.push({ ...(await inspectFolder(path)), writable });
    } catch (error) {
      throw new Error(`Cannot share ${path}: ${error.reason ?? error.code}`, { cause: error });
    }
  }
  const shared = createShared();
  shared.set(entries);
  return shared;
}
