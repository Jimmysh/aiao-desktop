import type { OrbitValue } from '@aiao/orbit';
import type { DesktopInteraction, DesktopWorkspaceRequest } from '@aiao/orbit/desktop';
import { Service, inject, signal } from '@angular/core';

import type { DiskPath } from '../disk/disk-path';
import { useFinderGitI18n } from '../i18n/finder-git-catalog';
import { useRemoteWorkspaceI18n } from '../i18n/remote-workspace-catalog';
import type { DesktopOpenOptions } from '../services/desktop-apps';
import { hashBytes } from '../services/github-worktree';
import { WindowManager } from '../services/window-manager';
import { RemoteVolumes } from './remote-volumes';
import { RemoteWorkspace } from './remote-workspace';

/** 窗口绑定的远程文件夹。 */
export type RemoteWorkspaceOptions = Pick<DesktopOpenOptions, 'projectId' | 'workspacePath'>;

/** 用 Aiao Code 打开着的远程文件夹（ADESK-US-224），一个窗口一份，关窗时丢掉。 */
@Service({ autoProvided: false })
export class RemoteWorkspaces {
  private readonly volumes = inject(RemoteVolumes);
  private readonly windows = inject(WindowManager);
  private readonly i18n = useRemoteWorkspaceI18n();
  private readonly opened = signal<ReadonlyMap<string, RemoteWorkspace>>(new Map());

  constructor() {
    /* 登记 Git 的失败原因。 */
    useFinderGitI18n();
  }

  /** 从 Finder 打开；读不到或编辑器装不下时，由窗口说明原因。 */
  async open(path: DiskPath): Promise<void> {
    const projectId = await this.projectIdOf(path);
    const { volume } = this.volumes.locate(path);
    const workspaceName = this.i18n.t('remoteWorkspace.windowName', {
      folder: path.at(-1)!,
      computer: volume.computer
    });
    this.windows.open('vscode', { projectId, workspacePath: path, workspaceName });
  }

  /** 窗口启动应用之前调用；返回是不是 Git 仓库。 */
  async prepare(options: RemoteWorkspaceOptions): Promise<{ readonly repository: boolean }> {
    const workspace = await this.workspace(options);
    await workspace.prepare();
    return { repository: workspace.repository() };
  }

  async call(
    options: RemoteWorkspaceOptions,
    request: DesktopWorkspaceRequest,
    interaction?: DesktopInteraction
  ): Promise<OrbitValue> {
    return (await this.workspace(options)).call(request, interaction);
  }

  find(projectId: string | undefined): RemoteWorkspace | undefined {
    return this.opened().get(projectId ?? '');
  }

  close(projectId: string): void {
    this.opened.update(all => new Map([...all].filter(([id]) => id !== projectId)));
  }

  private async workspace({ projectId = '', workspacePath = [] }: RemoteWorkspaceOptions): Promise<RemoteWorkspace> {
    /* 推出后重新打开的文件夹可能换了名字；同名的不一定还是原来那一个。 */
    if ((await this.projectIdOf(workspacePath)) !== projectId) throw this.volumes.error('missing', workspacePath);
    const existing = this.find(projectId);
    if (existing) return existing;
    const workspace = new RemoteWorkspace(projectId, workspacePath, this.volumes, this.i18n, file =>
      this.windows.open('vscode', { projectId, workspaceFile: file })
    );
    this.opened.update(all => new Map(all).set(projectId, workspace));
    return workspace;
  }

  /** 由登记、共享和文件夹决定，重新连接或改显示名之后不变；编辑器从中看不出是哪台电脑、哪个文件夹。 */
  private async projectIdOf(path: DiskPath): Promise<string> {
    const { volume, share, path: folder } = this.volumes.locate(path);
    const bytes = new TextEncoder().encode(JSON.stringify([volume.target, share, folder]));
    return `remote-${(await hashBytes(bytes)).slice(0, 48)}`;
  }
}
