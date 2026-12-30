import { Component, computed, effect, inject, output, untracked } from '@angular/core';

import { formatSize } from '../../disk/disk-kinds';
import { useRemoteWorkspaceI18n } from '../../i18n/remote-workspace-catalog';
import { RemoteVolumes } from '../../remote-folders/remote-volumes';
import type { ConflictChoice, WorkspaceConflict } from '../../remote-folders/remote-workspace';
import { RemoteWorkspaces } from '../../remote-folders/remote-workspaces';
import { DesktopAppServices } from '../../services/desktop-app-services';
import { DesktopWindow } from '../../services/desktop-window';
import { WindowManager } from '../../services/window-manager';
import { FocusTrap } from '../../shared/focus-trap';
import { diffHunksOf, diffLines, limitDiffHunks, linesOf } from '../github/github-diff';

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** 按 UTF-8 读；不是文本时为 `null`。 */
function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** 远程那一份在前，自己的在后；有一边不是文本时没有差异可看。 */
function compare({ theirs, mine }: WorkspaceConflict) {
  const before = theirs && textOf(theirs);
  const after = textOf(mine);
  if (before === null || after === null) return null;
  return limitDiffHunks(diffHunksOf(diffLines(linesOf(before), linesOf(after))));
}

/**
 * 用 Aiao Code 打开远程文件夹时，窗口底部的一条说明，和保存冲突时的弹窗（ADESK-US-224）。
 * 编辑器在另一个来源的 iframe 里，桌面改不了它的界面，所以都由桌面画在它外面。
 */
@Component({
  selector: 'app-remote-workspace-bar',
  imports: [FocusTrap],
  host: { style: 'display: contents' },
  styleUrl: './remote-workspace-bar.scss',
  templateUrl: './remote-workspace-bar.html'
})
export class RemoteWorkspaceBar {
  private readonly win = inject(DesktopWindow);
  private readonly windows = inject(WindowManager);
  private readonly volumes = inject(RemoteVolumes);
  private readonly workspaces = inject(DesktopAppServices).get(RemoteWorkspaces);
  private readonly path = this.win.options.workspacePath!;
  protected readonly i18n = useRemoteWorkspaceI18n();
  protected readonly id = this.win.id;
  protected readonly ready = computed(() => this.win.state() === 'ready');
  protected readonly folder = this.path.at(-1)!;
  protected readonly volume = computed(() => this.volumes.volumes().find(({ name }) => name === this.path[1]));
  protected readonly computer = computed(() => this.volume()?.computer ?? '');
  protected readonly online = computed(() => this.volume()?.online === true);
  protected readonly workspace = computed(() => this.workspaces.find(this.win.options.projectId));
  /** 登记时授权过终端的，才给入口。 */
  protected readonly terminal = computed(() => {
    const target = this.volumes.computers().find(({ target }) => target.id === this.volume()?.target)?.target;
    return target?.capabilities.includes('terminal') ? target.id : null;
  });
  protected readonly conflict = computed(() => this.workspace()?.conflict() ?? null);
  protected readonly review = computed(() => {
    const conflict = this.conflict();
    if (!conflict) return null;
    const { path, theirs, mine } = conflict;
    const size = (bytes: Uint8Array | null) => (bytes ? formatSize(bytes.length) : '');
    return {
      ...conflict,
      name: nameOf(path),
      deleted: theirs === null,
      diff: compare(conflict),
      sizes: { theirs: size(theirs), mine: size(mine) }
    };
  });

  /** 开始和结束等用户处理冲突。 */
  readonly asking = output<boolean>();
  /** 处理完了，键盘焦点交还编辑器。 */
  readonly answered = output<void>();
  /** 因为没连上而打不开的窗口，连上以后可以重试。 */
  readonly reconnected = output<void>();

  constructor() {
    let waiting = false;
    effect(() => {
      const failed = this.win.state() === 'failed';
      const online = this.online();
      if (failed && online && waiting) untracked(() => this.reconnected.emit());
      waiting = failed && !online;
    });
    let asked = false;
    effect(() => {
      const asking = this.conflict() !== null;
      if (asking === asked) return;
      asked = asking;
      untracked(() => this.asking.emit(asking));
      if (!asking) setTimeout(() => this.answered.emit());
    });
  }

  protected answer(choice: ConflictChoice, event?: Event): void {
    event?.stopPropagation();
    event?.preventDefault();
    this.conflict()?.answer(choice);
  }

  protected connect(): void {
    this.windows.open('finder', { path: this.path.slice(0, 2) });
  }

  protected openTerminal(target: string): void {
    this.windows.open('terminal', { force: true, remoteTerminal: target });
  }
}
