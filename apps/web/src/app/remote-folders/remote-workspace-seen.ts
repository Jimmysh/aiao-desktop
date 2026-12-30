const PREFIX = 'remote-workspace-seen:';

/** FNV-1a，只用来认出「是不是同一份」，不能还原出文件名。 */
function mark(path: string, version: string): string {
  let hash = 2166136261;
  for (const character of `${path}\0${version}`) {
    hash ^= character.codePointAt(0)!;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * 编辑器上次拿到的每个文件是哪一份（ADESK-US-224）。编辑器自己存着没保存的编辑，刷新后会接着用；
 * 期间远程改过的文件，第一次保存前要问用户，否则会盖掉远程的改动。只存散列，不存文件名和内容。
 */
export class SeenVersions {
  private readonly key: string;
  private readonly marks: ReadonlySet<string> | null;

  constructor(projectId: string) {
    this.key = `${PREFIX}${projectId}`;
    this.marks = this.read();
  }

  /** 这台浏览器从没打开过这个项目时，不会有留下来的编辑。 */
  stale(path: string, version: string): boolean {
    return this.marks !== null && !this.marks.has(mark(path, version));
  }

  record(files: Iterable<readonly [path: string, version: string]>): void {
    try {
      localStorage.setItem(this.key, Array.from(files, ([path, version]) => mark(path, version)).join(' '));
    } catch (error) {
      console.warn('The versions shown in the editor could not be remembered', error);
    }
  }

  private read(): ReadonlySet<string> | null {
    try {
      const stored = localStorage.getItem(this.key);
      return stored === null ? null : new Set(stored.split(' '));
    } catch {
      return null;
    }
  }
}
