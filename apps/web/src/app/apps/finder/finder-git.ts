import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  resource,
  signal,
  untracked
} from '@angular/core';

import type { DiskPath } from '../../disk/disk-path';
import { useFinderGitI18n } from '../../i18n/finder-git-catalog';
import { GIT_PROBLEMS, RemoteFolderError } from '../../remote-folders/remote-folder-client';
import type { GitChange, GitCommit, GitRepository, GitState, RemoteGit } from '../../remote-folders/remote-git';
import { RemoteVolumes } from '../../remote-folders/remote-volumes';
import { isKeyboardClick } from '../../services/focus-order';
import type { MenuEntry } from '../../services/menu';
import { PopoverService } from '../../services/popover';
import { FocusTrap } from '../../shared/focus-trap';
import { patchRows, type PatchRow } from './git-patch';

type Task = 'init' | 'commit' | 'discard' | 'fetch' | 'pull' | 'push' | 'stage' | 'switch';

interface DiffSide {
  readonly staged: boolean;
  readonly binary: boolean;
  readonly rows: readonly PatchRow[];
  readonly omitted: number;
}

/** 一次最多画这么多；再多会卡住页面，其余只报个数。 */
const MAX_SHOWN = 500;
const MAX_LINES = 2000;
/** 接口通用的原因里，在 Git 面板有自己说法的几个；其余用远程文件夹的说明。 */
const OWN_PROBLEMS: ReadonlySet<string> = new Set([
  ...GIT_PROBLEMS,
  'conflict',
  'exists',
  'invalid',
  'missing',
  'unsupported'
]);

/** 没提交的说明在关掉面板后还留着，直到刷新页面。 */
const drafts = new Map<string, string>();

const isStaged = ({ index, conflict }: GitChange): boolean => index !== '.' && !conflict;
const hasMore = ({ worktree }: GitChange): boolean => worktree !== '.';

/** 远程仓库的 Git 面板：改动、暂存、提交、历史、分支，以及和远端往来（ADESK-US-225）。 */
@Component({
  selector: 'app-finder-git',
  imports: [FocusTrap],
  host: {
    class: 'finder-git',
    'data-nodrag': '',
    role: 'region',
    '[attr.aria-label]': "i18n.t('apps.finder.git.panel')",
    '(window:focus)': 'refresh()'
  },
  styles: `
    :host {
      position: relative;
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--win);
      font-size: 12px;
      container-type: inline-size;
    }
    .bar,
    .new-branch {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 7px 12px;
      border-bottom: 0.5px solid var(--line);
    }
    .bar .btn {
      min-width: 0;
      padding: 0 10px;
    }
    .branch span {
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .grow {
      flex: 1;
    }
    [aria-disabled='true'] {
      opacity: 0.45;
    }
    .problem,
    .notice {
      flex: none;
      margin: 0;
      padding: 6px 12px;
      border-bottom: 0.5px solid var(--line);
      line-height: 1.45;
    }
    .problem {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 10px;
      box-shadow: inset 3px 0 0 var(--red);
    }
    .problem p {
      flex: 1 1 240px;
      margin: 0;
    }
    .notice {
      min-height: 17px;
      color: var(--txt-2);
    }
    .empty {
      margin: auto;
      padding: 24px;
      color: var(--txt-2);
      text-align: center;
    }
    .main {
      flex: 1;
      display: grid;
      grid-template-columns: minmax(200px, 34%) minmax(0, 1fr);
      min-height: 0;
    }
    .list {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-inline-end: 0.5px solid var(--line);
    }
    form {
      flex: none;
      display: grid;
      gap: 6px;
      padding: 10px 12px;
      border-bottom: 0.5px solid var(--line);
    }
    textarea,
    .new-branch input {
      box-sizing: border-box;
      width: 100%;
      padding: 5px 7px;
      border: 0.5px solid var(--line-2);
      border-radius: 5px;
      background: var(--field);
      color: var(--txt);
      font: inherit;
      resize: none;
    }
    .new-branch input {
      flex: 1 1 140px;
      width: auto;
    }
    .remark {
      margin: 0;
      color: var(--txt-2);
      font-size: 11px;
      line-height: 1.4;
    }
    .rows {
      flex: 1;
      min-height: 0;
      margin: 0;
      padding: 4px 6px;
      overflow: auto;
      list-style: none;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 0 6px;
      border-radius: 6px;
    }
    .row.on {
      background: var(--sel-soft);
    }
    .row input,
    .all input {
      flex: none;
      margin: 0;
    }
    .row button {
      flex: 1;
      display: flex;
      align-items: baseline;
      gap: 6px;
      min-width: 0;
      padding: 4px 0;
      text-align: start;
    }
    .nm,
    .dir {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nm {
      flex: 0 1 auto;
    }
    .dir {
      flex: 1 1000 auto;
      color: var(--txt-2);
      font-size: 11px;
    }
    .mark {
      flex: none;
      width: 14px;
      color: var(--txt-2);
      font-weight: 600;
      text-align: center;
    }
    .spoken {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .all {
      flex: none;
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 5px 12px;
      border-bottom: 0.5px solid var(--line);
      color: var(--txt-2);
    }
    .diff {
      min-width: 0;
      overflow: auto;
    }
    .diff .head {
      position: sticky;
      inset-block-start: 0;
      inset-inline-start: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 12px;
      border-bottom: 0.5px solid var(--line);
      background: var(--win-2);
    }
    .diff h3 {
      flex: 1;
      min-width: 0;
      margin: 0;
      overflow: hidden;
      font-size: 12px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .diff h4 {
      margin: 0;
      padding: 8px 12px 4px;
      color: var(--txt-2);
      font-size: 11px;
    }
    .diff .remark {
      padding: 6px 12px;
    }
    .lines {
      width: max-content;
      min-width: 100%;
      font: 11.5px/1.55 var(--mono, ui-monospace, Menlo, monospace);
    }
    .line {
      display: grid;
      grid-template-columns: 44px 44px 18px 1fr;
      white-space: pre;
      tab-size: 4;
    }
    .line span {
      color: var(--txt-2);
      text-align: end;
      user-select: none;
    }
    .line .sign {
      text-align: center;
    }
    .line code {
      padding-inline-end: 12px;
      font: inherit;
    }
    .line.add {
      background: color-mix(in srgb, var(--green) 18%, transparent);
    }
    .line.delete {
      background: color-mix(in srgb, var(--red) 16%, transparent);
    }
    .line.hunk,
    .line.meta {
      background: var(--hover);
      color: var(--txt-2);
    }
    .commits {
      flex: 1;
      min-height: 0;
      margin: 0;
      padding: 4px 12px 12px;
      overflow: auto;
      list-style: none;
    }
    .commits li {
      padding: 7px 0;
      border-bottom: 0.5px solid var(--line);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .commits small {
      display: block;
      color: var(--txt-2);
      font-size: 11px;
    }
    @container (max-width: 520px) {
      .main {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: minmax(0, 3fr) minmax(0, 2fr);
      }
      .list {
        border-inline-end: 0;
        border-bottom: 0.5px solid var(--line);
      }
    }
  `,
  templateUrl: './finder-git.html'
})
export class FinderGit {
  private readonly volumes = inject(RemoteVolumes);
  private readonly popover = inject(PopoverService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly volume = computed(() => this.volumes.volumes().find(({ name }) => name === this.root()[1]));
  private readonly git = computed<RemoteGit | null>(() => (this.volume() ? this.volumes.git(this.root()) : null));
  /** 要看哪个文件的改动；刷新后没变化就不重新取，滚动位置不丢。 */
  private readonly wanted = computed(
    () => {
      const change = this.change();
      const git = this.git();
      const staged = this.state()?.staged ?? '';
      return change && git && this.online() && !change.blocked ? { git, change, staged } : undefined;
    },
    { equal: (a, b) => a?.git === b?.git && a?.staged === b?.staged && same(a?.change, b?.change) }
  );
  /** 每次读取或操作加一；晚到的旧结果不会盖掉新的。 */
  private turn = 0;
  private reading = false;
  private again = false;
  private settled = false;
  private destroyed = false;

  protected readonly i18n = useFinderGitI18n();
  protected readonly online = computed(() => this.volume()?.online === true);
  protected readonly writable = computed(() => this.volume()?.writable === true);
  protected readonly state = signal<GitState | null>(null);
  protected readonly task = signal<Task | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly notice = signal('');
  protected readonly tab = signal<'changes' | 'history'>('changes');
  protected readonly creating = signal(false);
  protected readonly discarding = signal<GitChange | null>(null);
  protected readonly message = signal('');
  protected readonly selected = signal<string | null>(null);
  protected readonly commits = signal<readonly GitCommit[] | null>(null);
  protected readonly moreCommits = signal(false);
  protected readonly shown = computed(() => this.state()?.changes.slice(0, MAX_SHOWN) ?? []);
  protected readonly hiddenCount = computed(() => (this.state()?.total ?? 0) - this.shown().length);
  protected readonly stagedCount = computed(() => this.state()?.changes.filter(isStaged).length ?? 0);
  protected readonly canCommit = computed(() => !this.task() && this.stagedCount() > 0 && !!this.message().trim());
  /** 「暂存全部」管得到的文件。 */
  protected readonly stageable = computed(
    () => this.state()?.changes.filter(({ blocked, conflict }) => !blocked && !conflict) ?? []
  );
  protected readonly allStaged = computed(() => this.stageable().length > 0 && !this.stageable().some(hasMore));
  protected readonly change = computed(
    () => this.state()?.changes.find(({ path }) => path === this.selected()) ?? null
  );
  protected readonly diff = resource({
    params: () => this.wanted(),
    loader: async ({ params: { git, change }, abortSignal }): Promise<readonly DiffSide[]> => {
      const sides = [...(isStaged(change) ? [true] : []), ...(hasMore(change) ? [false] : [])];
      return Promise.all(
        sides.map(async staged => {
          const { patch, binary } = await git.diff(change.path, staged, abortSignal);
          const rows = patchRows(patch);
          return { staged, binary, rows: rows.slice(0, MAX_LINES), omitted: Math.max(0, rows.length - MAX_LINES) };
        })
      );
    }
  });
  protected readonly alertId = 'finder-git-discard';

  /** 仓库所在的文件夹，和 Finder 现在打开的文件夹。 */
  readonly root = input.required<DiskPath>();
  readonly path = input.required<DiskPath>();
  /** 打开时先初始化仓库。 */
  readonly initialize = input(false);
  readonly repository = output<GitRepository>();
  /** 没有仓库可显示时回到文件列表。 */
  readonly closed = output<void>();

  constructor() {
    effect(() => {
      const key = this.root().join('/');
      untracked(() => {
        this.state.set(null);
        this.selected.set(null);
        this.commits.set(null);
        this.message.set(drafts.get(key) ?? '');
      });
    });
    let started = false;
    effect(() => {
      if (!this.git() || !this.online()) return;
      const first = !started;
      started = true;
      if (first && this.initialize()) void untracked(() => this.act('init', git => git.init()));
      else void untracked(() => this.refresh());
    });
    /* 正在看的文件夹变了，仓库的状态多半也变了。 */
    this.volumes.follow(() => [this.root()]);
    effect(() => {
      this.volumes.nodeAt(this.root());
      this.volumes.nodeAt(this.path());
      if (untracked(this.state)) void untracked(() => this.refresh());
    });
    effect(() => {
      const head = this.state()?.head;
      if (this.tab() === 'history' && head !== undefined) void untracked(() => this.loadCommits(true));
    });
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  async refresh(): Promise<void> {
    const git = this.git();
    if (!git || !this.online() || this.task()) return;
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    const turn = ++this.turn;
    try {
      const state = await git.status();
      if (turn === this.turn) this.accept(state);
    } catch (error) {
      /* 断线由上面那一条说明；别的原因只在还没有内容时说，免得盖掉刚才的操作结果。 */
      if (turn === this.turn && !this.state()) this.fail(error);
    }
    this.reading = false;
    if (!this.again) return;
    this.again = false;
    await this.refresh();
  }

  protected retry(): void {
    this.problem.set(null);
    if (this.initialize() && !this.state()) void this.act('init', git => git.init());
    else void this.refresh();
  }

  protected setMessage(text: string): void {
    this.message.set(text);
    drafts.set(this.root().join('/'), text);
  }

  protected async commit(): Promise<void> {
    const staged = this.state()?.staged;
    if (!this.canCommit() || staged === undefined) return;
    if (await this.act('commit', git => git.commit(this.message(), staged))) this.setMessage('');
  }

  protected messageKey(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.isComposing) return;
    event.preventDefault();
    void this.commit();
  }

  /** 勾选状态以远程的结果为准，所以不让浏览器先改。 */
  protected toggle(event: Event, change: GitChange): void {
    event.preventDefault();
    const { path } = change;
    void this.act('stage', git => (hasMore(change) ? git.stage([path]) : git.unstage([path])));
  }

  protected toggleAll(event: Event): void {
    event.preventDefault();
    const files = this.stageable();
    if (this.allStaged()) void this.act('stage', git => git.unstage(files.map(({ path }) => path)));
    else void this.act('stage', git => git.stage(files.filter(hasMore).map(({ path }) => path)));
  }

  protected checked(change: GitChange): boolean {
    return isStaged(change) && !hasMore(change);
  }

  protected partial(change: GitChange): boolean {
    return isStaged(change) && hasMore(change);
  }

  /** 已经暂存的总能取消；还没暂存的，要能在这里操作才行。 */
  protected fixed(change: GitChange): boolean {
    return !this.writable() || !!change.conflict || (!!change.blocked && !this.checked(change));
  }

  protected canDiscard(change: GitChange): boolean {
    return this.writable() && hasMore(change) && !change.blocked && !change.conflict && !this.state()?.unfinished;
  }

  protected finishDiscard(confirmed: boolean, event?: Event): void {
    event?.stopPropagation();
    const change = this.discarding();
    this.discarding.set(null);
    if (confirmed && change) void this.act('discard', git => git.discard(change));
  }

  protected fetch(): void {
    void this.act('fetch', git => git.fetch());
  }

  protected pull(): void {
    const branch = this.state()?.branch;
    if (branch) void this.act('pull', git => git.pull(branch));
  }

  protected push(): void {
    const branch = this.state()?.branch;
    if (branch) void this.act('push', git => git.push(branch));
  }

  protected async branchMenu(anchor: HTMLElement, event: MouseEvent): Promise<void> {
    const keyboard = isKeyboardClick(event);
    const git = this.git();
    if (!git || this.task()) return;
    let branches: readonly string[];
    try {
      branches = await git.branches();
    } catch (error) {
      this.fail(error);
      return;
    }
    if (this.destroyed) return;
    const current = this.state()?.branch;
    const label = this.i18n.t('apps.finder.git.branch', { branch: current ?? '' });
    const items: MenuEntry[] = branches.map(branch => ({
      id: `branch-${branch}`,
      label: branch,
      checked: branch === current,
      disabled: !this.writable(),
      run: () => {
        if (branch !== current) void this.act('switch', next => next.switchTo(branch, false));
      }
    }));
    if (branches.length) items.push('-');
    items.push({
      id: 'new-branch',
      label: this.i18n.t('apps.finder.git.newBranch'),
      disabled: !this.writable(),
      run: () => this.startBranch()
    });
    this.popover.menuUnder(anchor, items, { keyboard, label });
  }

  protected async createBranch(name: HTMLInputElement): Promise<void> {
    const branch = name.value.trim();
    if (!branch) return;
    if (await this.act('switch', git => git.switchTo(branch, true))) this.closeBranch();
  }

  protected closeBranch(): void {
    this.creating.set(false);
    this.focusLater('.branch');
  }

  protected async loadCommits(fromStart: boolean): Promise<void> {
    const git = this.git();
    if (!git) return;
    const known = fromStart ? [] : (this.commits() ?? []);
    try {
      const { commits, more } = await git.log(known.length);
      if (git !== this.git()) return;
      this.commits.set([...known, ...commits]);
      this.moreCommits.set(more);
    } catch (error) {
      this.fail(error);
    }
  }

  protected nameOf(path: string): string {
    return path.replace(/\/$/u, '').split('/').at(-1)!;
  }

  protected folderOf(path: string): string {
    return path.replace(/\/$/u, '').split('/').slice(0, -1).join('/');
  }

  protected mark(change: GitChange): string {
    return { added: 'A', conflict: '!', deleted: 'D', modified: 'M', renamed: 'R' }[kindOf(change)];
  }

  /** 改了什么，以及不能操作的原因；画面上只有一个字母，读屏念这一句。 */
  protected describe(change: GitChange): string {
    const kind = this.i18n.t(`apps.finder.git.state.${kindOf(change)}`, { from: change.from ?? '' });
    const blocked = change.blocked && this.i18n.t(`apps.finder.git.blocked.${change.blocked}`);
    return [kind, blocked].filter(Boolean).join(', ');
  }

  protected blockedText(change: GitChange): string {
    return `${change.path} ${this.i18n.t(`apps.finder.git.blocked.${change.blocked}`)}`;
  }

  protected diffProblem(): string {
    return this.explain(this.diff.error());
  }

  protected dateOf(commit: GitCommit): string {
    return this.i18n.formatDate(new Date(commit.date), {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  }

  private async act(task: Task, work: (git: RemoteGit) => Promise<GitState>): Promise<boolean> {
    const git = this.git();
    if (!git || this.task()) return false;
    const turn = ++this.turn;
    this.task.set(task);
    this.problem.set(null);
    this.notice.set(this.i18n.t(`apps.finder.git.doing.${task}`));
    let failed: unknown;
    try {
      const state = await work(git);
      if (turn === this.turn) this.accept(state);
      const { branch } = state;
      const count = state.changes.filter(isStaged).length;
      this.notice.set(this.i18n.t(`apps.finder.git.done.${task}`, { branch: branch ?? '', count }));
    } catch (error) {
      failed = error;
      this.notice.set('');
      this.fail(error);
    }
    this.task.set(null);
    /* 失败多半是因为仓库已经变了，重新读一遍。 */
    if (failed && this.state()) void this.refresh();
    return !failed;
  }

  private accept(state: GitState): void {
    this.keepFocus();
    this.state.set(state);
    this.repository.emit(state.repository);
    this.settle();
  }

  private fail(error: unknown): void {
    this.problem.set(this.explain(error));
    this.settle();
  }

  private explain(error: unknown): string {
    const problem = error instanceof RemoteFolderError ? error.problem : 'unavailable';
    return this.i18n.t(
      OWN_PROBLEMS.has(problem) ? `apps.finder.git.problem.${problem}` : `error.remoteFolder.${problem}`
    );
  }

  /** 从菜单打开时，原来的键盘焦点随文件列表一起藏起来了，第一次有内容时接过来。 */
  private settle(): void {
    if (this.settled) return;
    this.settled = true;
    const { activeElement, body } = this.host.ownerDocument;
    if (
      this.initialize() ||
      !activeElement ||
      activeElement === body ||
      !(activeElement as HTMLElement).checkVisibility?.()
    )
      this.focusLater('.branch, .problem button');
  }

  /** 焦点所在的文件或按钮随新状态消失时，交给同一位置的文件；没有文件了就交给分支按钮。 */
  private keepFocus(): void {
    const { host } = this;
    const active = host.ownerDocument.activeElement;
    if (!host.contains(active)) return;
    const path = active?.closest<HTMLElement>('[data-file]')?.dataset['file'] ?? this.selected();
    const at = this.shown().findIndex(change => change.path === path);
    const restore = () => {
      if (active?.isConnected) return;
      const rows = host.querySelectorAll<HTMLElement>('[data-file] button');
      (rows[Math.min(Math.max(at, 0), rows.length - 1)] ?? host.querySelector<HTMLElement>('.branch'))?.focus();
    };
    afterNextRender(restore, { injector: this.injector });
  }

  private startBranch(): void {
    this.creating.set(true);
    this.focusLater('.new-branch input');
  }

  private focusLater(selector: string): void {
    afterNextRender(() => this.host.querySelector<HTMLElement>(selector)?.focus(), { injector: this.injector });
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function kindOf({ index, worktree, conflict }: GitChange): 'added' | 'conflict' | 'deleted' | 'modified' | 'renamed' {
  if (conflict) return 'conflict';
  if (worktree === 'D' || index === 'D') return 'deleted';
  if (index === 'R') return 'renamed';
  return index === 'A' || worktree === '?' ? 'added' : 'modified';
}
