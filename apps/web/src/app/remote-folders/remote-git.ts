import { RemoteFolderError, type RemoteFolderClient } from './remote-folder-client';

/** 一个改过的文件。`index` 是已暂存的部分，`worktree` 是还没暂存的部分，字母与 `git status` 相同，`.` 表示没有。 */
export interface GitChange {
  readonly path: string;
  /** 改名之前的路径。 */
  readonly from?: string;
  readonly index: string;
  readonly worktree: string;
  readonly conflict?: boolean;
  /** 现在内容的版本；文件已经删除时没有。放弃改动时由网关核对。 */
  readonly version?: string;
  /** 不能在这里操作的原因：放凭据的文件、要经过过滤程序（如 Git LFS），或里面是另一个仓库。 */
  readonly blocked?: 'locked' | 'filtered' | 'repository';
}

export interface GitRepository {
  /** 仓库在共享里的相对路径。 */
  readonly path: string;
  readonly branch: string | null;
}

export interface GitState {
  readonly repository: GitRepository;
  readonly head: string | null;
  readonly branch: string | null;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly remote: string | null;
  /** 有没做完的合并或变基。 */
  readonly unfinished: boolean;
  /** 已暂存内容的标记；提交时带上，网关据此确认提交的就是用户看到的。 */
  readonly staged: string;
  readonly changes: readonly GitChange[];
  /** 一共有多少个改过的文件；太多时 `changes` 只有前面一部分。 */
  readonly total: number;
}

export interface GitCommit {
  readonly id: string;
  readonly author: string;
  readonly email: string;
  readonly date: string;
  readonly subject: string;
}

export interface GitPatch {
  readonly patch: string;
  readonly binary: boolean;
  /** 二进制文件改动前后各有多少字节；没有那一边时为 `null`。 */
  readonly sizes: readonly [number | null, number | null];
}

/** 网关一次最多接受这么多个文件。 */
const MAX_FILES = 1000;

const text = (value: unknown): value is string => typeof value === 'string';
const optionalText = (value: unknown): value is string | null => value === null || text(value);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const BLOCKED = new Set<unknown>([undefined, 'locked', 'filtered', 'repository']);

function broken(): never {
  throw new RemoteFolderError('unavailable');
}

function readRepository(value: unknown): GitRepository {
  const { path, branch } = (value ?? {}) as Record<string, unknown>;
  return text(path) && optionalText(branch) ? { path, branch } : broken();
}

const isChange = (value: unknown): value is GitChange => {
  const { path, from, index, worktree, version, blocked } = (value ?? {}) as Record<string, unknown>;
  return (
    [path, index, worktree].every(text) &&
    [from, version].every(item => item === undefined || text(item)) &&
    BLOCKED.has(blocked)
  );
};

function readState(value: object): GitState {
  const { repository, head, branch, upstream, ahead, behind, remote, unfinished, staged, changes, total } =
    value as Record<string, unknown>;
  if (![head, branch, upstream, remote].every(optionalText) || ![ahead, behind, total].every(count)) return broken();
  if (typeof unfinished !== 'boolean' || !text(staged) || !Array.isArray(changes) || !changes.every(isChange))
    return broken();
  /* 新文件在 Git 的结果里排在最后；暂存以后会跳到前面，所以统一按路径排。 */
  const sorted = changes.toSorted((a, b) => (a.path < b.path ? -1 : 1));
  return { ...(value as GitState), repository: readRepository(repository), changes: sorted };
}

/** 对一个远程文件夹所在的仓库执行 Git 操作；都在那台电脑上完成（ADESK-US-225）。 */
export class RemoteGit {
  constructor(
    private readonly client: Pick<RemoteFolderClient, 'git'>,
    private readonly share: string,
    private readonly path: string
  ) {}

  /** 这个文件夹在哪个仓库里；不在仓库里时为 `null`。不需要那台电脑装有 Git。 */
  async repository(signal?: AbortSignal): Promise<GitRepository | null> {
    const { repository } = (await this.run('repository', undefined, signal)) as { repository?: unknown };
    return repository === null ? null : readRepository(repository);
  }

  async status(signal?: AbortSignal): Promise<GitState> {
    return readState(await this.run('status', undefined, signal));
  }

  async init(): Promise<GitState> {
    return readState(await this.run('init'));
  }

  /** `context` 是改动前后各带几行；不给时与 `git diff` 相同。 */
  async diff(file: string, staged: boolean, signal?: AbortSignal, context?: number): Promise<GitPatch> {
    const { patch, binary, sizes } = (await this.run('diff', { file, staged, context }, signal)) as Record<
      string,
      unknown
    >;
    if (!text(patch) || typeof binary !== 'boolean') return broken();
    const [before = null, after = null] = Array.isArray(sizes) ? (sizes as unknown[]) : [];
    if (![before, after].every(size => size === null || count(size))) return broken();
    return { patch, binary, sizes: [before as number | null, after as number | null] };
  }

  async log(skip: number): Promise<{ readonly commits: readonly GitCommit[]; readonly more: boolean }> {
    const { commits, more } = (await this.run('log', { skip })) as Record<string, unknown>;
    const valid = (item: unknown) => {
      const { id, author, date, subject } = (item ?? {}) as Record<string, unknown>;
      return [id, author, date, subject].every(text);
    };
    if (!Array.isArray(commits) || !commits.every(valid) || typeof more !== 'boolean') return broken();
    return { commits: commits as GitCommit[], more };
  }

  async branches(): Promise<readonly string[]> {
    const { branches } = (await this.run('branches')) as { branches?: unknown };
    return Array.isArray(branches) && branches.every(text) ? branches : broken();
  }

  stage(files: readonly string[]): Promise<GitState> {
    return this.each('stage', files);
  }

  unstage(files: readonly string[]): Promise<GitState> {
    return this.each('unstage', files);
  }

  /** 放弃还没暂存的改动，无法恢复。带着用户看到的版本，之后又改过就不动。 */
  discard({ path, version }: GitChange): Promise<GitState> {
    return this.change('discard', { files: [{ path, version }] });
  }

  commit(message: string, staged: string): Promise<GitState> {
    return this.change('commit', { message, staged });
  }

  switchTo(branch: string, create: boolean): Promise<GitState> {
    return this.change('switch', { branch, create });
  }

  fetch(): Promise<GitState> {
    return this.change('fetch');
  }

  /** `branch` 是用户看到的当前分支；在那台电脑上换过分支时，网关不会动另一个分支。 */
  pull(branch: string): Promise<GitState> {
    return this.change('pull', { branch });
  }

  push(branch: string): Promise<GitState> {
    return this.change('push', { branch });
  }

  private async each(operation: string, files: readonly string[]): Promise<GitState> {
    let state: GitState | undefined;
    for (let start = 0; start < files.length; start += MAX_FILES)
      state = await this.change(operation, { files: files.slice(start, start + MAX_FILES) });
    return state ?? this.status();
  }

  private async change(operation: string, body?: object): Promise<GitState> {
    return readState(await this.run(operation, body));
  }

  private run(operation: string, body?: object, signal?: AbortSignal): Promise<object> {
    return this.client.git(operation, this.share, this.path, body, signal);
  }
}
