import type { GitFileDiff, GitFileVersion, GitStatus } from '../services/git/git-protocol';
import { RemoteFolderError } from './remote-folder-client';
import type { GitChange, GitState, RemoteGit } from './remote-git';

/** 足够把整个文件都当作上下文。 */
const WHOLE_FILE = 1_000_000;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** 从带全部上下文的补丁还原改动前后的全文；补丁里没有内容（只改了名字或权限）时为 `null`。 */
export function patchTexts(patch: string): { readonly base: string; readonly modified: string } | null {
  const base: string[] = [];
  const modified: string[] = [];
  let last: string[][] | null = null;
  for (const line of patch.replace(/\n$/u, '').split('\n')) {
    if (line.startsWith('@@')) last = [];
    else if (!last) continue;
    /* 「文件末尾没有换行」：上一行多补的换行去掉。 */ else if (line.startsWith('\\'))
      for (const side of last) side.push(side.pop()!.slice(0, -1));
    else {
      last =
        line.startsWith('+') ? [modified]
        : line.startsWith('-') ? [base]
        : [base, modified];
      for (const side of last) side.push(`${line.slice(1)}\n`);
    }
  }
  return last && { base: base.join(''), modified: modified.join('') };
}

/** 把远程仓库的 Git 操作换成编辑器认识的样子。编辑器只看得到打开的文件夹，路径都相对于它。 */
export class RemoteWorkspaceGit {
  /** 编辑器最近看到的状态；提交和放弃改动时据此核对。 */
  private seen: GitState | null = null;

  constructor(
    private readonly git: RemoteGit,
    /** 打开的文件夹在仓库里的相对路径，仓库本身是空串。 */
    private readonly folder: string,
    /** 编辑器手里这个文件的内容。 */
    private readonly held: (path: string) => { readonly version: string; readonly bytes: Uint8Array } | undefined,
    private readonly outsideStaged: () => Error
  ) {}

  async status(signal?: AbortSignal): Promise<Omit<GitStatus, 'raw'>> {
    const state = (this.seen = await this.git.status(signal));
    const entries = state.changes.filter(({ path }) => this.inside(path)).map(change => this.entry(change));
    return { head: state.head, branch: state.branch ?? state.head?.slice(0, 7) ?? '', entries };
  }

  async stage(paths: readonly string[]): Promise<null> {
    this.seen = await this.git.stage(await this.usable(paths));
    return null;
  }

  async unstage(paths: readonly string[]): Promise<null> {
    this.seen = await this.git.unstage(await this.usable(paths));
    return null;
  }

  async diff(path: string, kind: 'working' | 'staged', signal?: AbortSignal): Promise<Omit<GitFileDiff, 'projectId'>> {
    const change = (await this.current()).changes.find(item => item.path === this.full(path));
    if (change?.conflict) throw new RemoteFolderError('unfinished');
    const { patch, binary, sizes } = await this.git.diff(this.full(path), kind === 'staged', signal, WHOLE_FILE);
    const [header] = patch.split(/^@@/mu, 1);
    /* 只改了名字时补丁里没有内容，两边都是现在这一份。 */
    const held = this.held(path)?.bytes;
    const same = held ? decoder.decode(held) : '';
    const texts = patchTexts(patch) ?? { base: same, modified: same };
    const side = (exists: boolean, text: string, size: number | null): GitFileVersion => ({
      exists,
      binary: exists && binary,
      text: exists && !binary ? text : null,
      byteLength:
        !exists ? 0
        : binary ? (size ?? 0)
        : encoder.encode(text).length
    });
    return {
      path,
      kind,
      base: side(!/^new file mode/mu.test(header), texts.base, sizes[0]),
      modified: side(!/^deleted file mode/mu.test(header), texts.modified, sizes[1])
    };
  }

  /** 编辑器里的内容要和 Git 看到的是同一份，否则用户不知道自己放弃的是什么。 */
  async discard(path: string): Promise<void> {
    const change = (await this.current()).changes.find(item => item.path === this.full(path));
    /* 不能在这里操作的，由网关说明原因。 */
    const blocked = !!change?.blocked || !!change?.conflict;
    if (!change || (!blocked && change.version && change.version !== this.held(path)?.version))
      throw new RemoteFolderError('conflict');
    this.seen = await this.git.discard(change);
  }

  async commit(message: string): Promise<string> {
    const { changes, total, staged } = await this.current();
    /* 提交的是整个仓库已暂存的内容；在这里看不到的，不替用户提交。 */
    const hidden = changes.some(({ path, index, worktree }) => !this.inside(path) && index !== '.' && worktree !== '?');
    if (hidden || (this.folder && total > changes.length)) throw this.outsideStaged();
    this.seen = await this.git.commit(message, staged);
    return this.seen.head!;
  }

  async history(): Promise<readonly { readonly oid: string; readonly message: string }[]> {
    const { commits } = await this.git.log(0);
    return commits.map(({ id, subject }) => ({ oid: id, message: subject }));
  }

  /** 「全部暂存」跳过不能在这里操作的，它们仍列在改动里；只选了它们时照样交给网关，由它说明原因。 */
  private async usable(paths: readonly string[]): Promise<readonly string[]> {
    const { changes } = await this.current();
    const skipped = new Set(changes.filter(({ blocked, conflict }) => blocked || conflict).map(({ path }) => path));
    const all = paths.map(path => this.full(path));
    const usable = all.filter(path => !skipped.has(path));
    return usable.length ? usable : all;
  }

  private async current(): Promise<GitState> {
    return (this.seen ??= await this.git.status());
  }

  private entry({ path, from, index, worktree }: GitChange): GitStatus['entries'][number] {
    const letter = (value: string) => (value === '.' ? ' ' : value);
    return {
      /* 里面是另一个仓库时，Git 给的路径以 `/` 结尾。 */
      path: this.relative(path).replace(/\/$/u, ''),
      ...(from !== undefined && { originalPath: this.inside(from) ? this.relative(from) : from }),
      index: worktree === '?' ? '?' : letter(index),
      worktree: letter(worktree)
    };
  }

  private inside(path: string): boolean {
    return !this.folder || path.startsWith(`${this.folder}/`);
  }

  private relative(path: string): string {
    return this.folder ? path.slice(this.folder.length + 1) : path;
  }

  private full(path: string): string {
    return this.folder ? `${this.folder}/${path}` : path;
  }
}
