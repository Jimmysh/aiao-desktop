import { useI18n } from '@aiao/rx-i18n-angular';
import { Component, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';

import { formatSize } from '../../disk/disk-kinds';
import { VOLUMES } from '../../disk/disk-path';
import { RemoteFiles } from '../../remote-folders/remote-files';
import type { GitRepository } from '../../remote-folders/remote-git';
import { RemoteVolumes } from '../../remote-folders/remote-volumes';
import { GATEWAY_RESUME, GatewayPairings } from '../../services/gateway-pairings';
import { WindowManager } from '../../services/window-manager';

/** 「网络」和远程文件夹上方的一条：连接情况、只读、还没上传的内容，以及连接、推出和登记（ADESK-US-219）。 */
@Component({
  selector: 'app-finder-remote-bar',
  host: { class: 'finder-remote', 'data-nodrag': '' },
  styles: `
    :host {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 10px;
      padding: 6px 12px;
      border-bottom: 0.5px solid var(--line);
      color: var(--txt-2);
      font-size: 11.5px;
      line-height: 1.45;
    }
    p {
      flex: 1 1 200px;
      margin: 0;
    }
    .git span {
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .git[aria-pressed='true'] {
      background: var(--sel-soft);
    }
    form {
      display: flex;
      flex: 1 1 100%;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    input {
      flex: 1 1 140px;
      min-width: 0;
      max-width: 260px;
      padding: 3px 7px;
      border: 0.5px solid var(--line-2);
      border-radius: 5px;
      background: var(--field);
      color: var(--txt);
      font: inherit;
    }
  `,
  template: `
    <p data-remote-status>
      {{ status() }}
      @if (unsent().waiting; as count) {
        · {{ i18n.t('apps.finder.remote.waiting', { count }) }}
      }
      @if (unsent().conflicts; as count) {
        · {{ i18n.t('apps.finder.remote.conflicts', { count }) }}
      }
    </p>
    @if (!computer() || computer()?.state === 'denied') {
      <button class="btn" (click)="register()" data-remote-register tabindex="0" type="button">
        {{ i18n.t(computer() ? 'apps.finder.remote.openSettings' : 'apps.finder.remote.addComputer') }}
      </button>
    }
    @if (gitLabel(); as label) {
      <button
        class="btn git"
        [attr.aria-pressed]="gitOpen()"
        (click)="git.emit()"
        data-remote-git
        tabindex="0"
        type="button"
      >
        <span>{{ label }}</span>
      </button>
    }
    @if (volume()) {
      <button class="btn" (click)="eject.emit()" data-remote-eject tabindex="0" type="button">
        {{ i18n.t('apps.finder.remote.eject') }}
      </button>
    }
    @if (resume(); as label) {
      <button class="btn pri" (click)="reconnect()" data-remote-resume tabindex="0" type="button">
        {{ i18n.t(label) }}
      </button>
    }
    @if (needsCode()) {
      <form (submit)="$event.preventDefault(); connect(code)">
        <input
          #code
          [attr.aria-label]="i18n.t('shell.gateway.code')"
          [placeholder]="i18n.t('shell.gateway.code')"
          autocomplete="off"
          data-remote-code
          required
          type="password"
        />
        <button class="btn pri" [disabled]="link() === 'connecting'" data-remote-connect tabindex="0" type="submit">
          {{ i18n.t('shell.gateway.connect') }}
        </button>
        <span role="status">
          @if (tried() && link() !== 'unpaired') {
            {{ i18n.t('shell.gateway.state.' + link()) }}
          }
        </span>
      </form>
    }
  `
})
export class FinderRemoteBar {
  private readonly volumes = inject(RemoteVolumes);
  private readonly pairings = inject(GatewayPairings);
  private readonly windows = inject(WindowManager);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** 从这里去登记时已经有的电脑；多出来的那一台就是刚登记的。 */
  private known: ReadonlySet<string> | null = null;
  private readonly address = computed(() => this.computer()?.target.address ?? '');
  /** 记住了配对码（ADESK-US-227）：不用再输，等它自动连上，或由本人点一下。 */
  private readonly remembered = computed(() => this.pairings.remembers(this.address()));
  /** 在这里提交过配对码：说明失败的原因，成功后表单留到共享文件夹列出来。 */
  protected readonly tried = signal(false);
  protected readonly i18n = useI18n();
  protected readonly volume = computed(() => {
    const [root, name] = this.path();
    return root === VOLUMES ? this.volumes.volumes().find(volume => volume.name === name) : undefined;
  });
  protected readonly computer = computed(() => {
    const [, name] = this.path();
    const volume = this.volume();
    return this.volumes
      .computers()
      .find(computer => (volume ? computer.target.id === volume.target : computer.name === name));
  });
  /** 这台电脑的网关连接现在怎么样。 */
  protected readonly link = computed(() => this.pairings.presence(this.address()));
  protected readonly needsCode = computed(
    () => this.computer()?.state === 'offline' && (this.tried() || (this.link() !== 'connected' && !this.remembered()))
  );
  protected readonly resume = computed(() =>
    this.computer()?.state === 'offline' && this.remembered() && !this.needsCode() ?
      GATEWAY_RESUME[this.link()]
    : undefined
  );
  protected readonly unsent = computed(() => {
    const files = this.volumes.unsentIn(this.volume()?.name ?? '');
    const conflicts = files.filter(({ state }) => state === 'conflict').length;
    return { waiting: files.length - conflicts, conflicts };
  });
  protected readonly gitLabel = computed(() => {
    const repository = this.repository();
    if (!repository) return '';
    return repository.branch ? this.i18n.t('apps.finder.remote.git', { branch: repository.branch }) : 'Git';
  });
  protected readonly status = computed(() => {
    const computer = this.computer();
    if (!computer) {
      const empty = this.path()[0] === VOLUMES || !this.volumes.computers().length;
      return this.i18n.t(empty ? 'apps.finder.remote.noComputers' : 'apps.finder.remote.pickComputer');
    }
    const { name, state, target } = computer;
    if (state === 'online') {
      const connected = this.i18n.t('apps.finder.remote.connected', { computer: name });
      return this.volume()?.writable === false ?
          `${connected} · ${this.i18n.t('apps.finder.remote.readOnly')}`
        : connected;
    }
    if (state !== 'offline') return this.i18n.t(`apps.finder.remote.state.${state}`, { computer: name });
    const link = this.link();
    const kind =
      link === 'connecting' || link === 'connected' ? 'connecting'
      : link === 'replaced' || link === 'elsewhere' ? 'elsewhere'
      : this.pairings.held(target.address) ? 'held'
      : link === 'disconnected' || link === 'unreachable' ? 'retrying'
      : 'offline';
    const text = this.i18n.t(`apps.finder.remote.state.${kind}`, { computer: name });
    const seen = this.volume() && this.volumes.seenAt(target.id);
    if (!seen) return text;
    const time = this.i18n.formatDate(seen, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `${text} ${this.i18n.t('apps.finder.remote.seen', { time })}`;
  });

  readonly path = input.required<readonly string[]>();
  /** 这个文件夹所在的 Git 仓库；不在仓库里时为空。 */
  readonly repository = input<GitRepository | null>(null);
  readonly gitOpen = input(false);
  readonly eject = output<void>();
  /** 打开或收起 Git 面板。 */
  readonly git = output<void>();
  /** 在这里连上了，键盘焦点还在马上要收起的表单里。 */
  readonly connected = output<void>();
  /** 从这里去登记的电脑登记好了。 */
  readonly added = output<string>();

  constructor() {
    /* 在表单从页面上拿掉之前执行。 */
    effect(() => {
      if (this.needsCode()) return;
      untracked(() => this.tried.set(false));
      if (this.host.querySelector('form')?.contains(this.host.ownerDocument.activeElement)) this.connected.emit();
    });
    effect(() => {
      const added = this.volumes.computers().find(({ target }) => this.known && !this.known.has(target.id));
      if (!added) return;
      this.known = null;
      this.added.emit(added.name);
    });
  }

  protected connect(code: HTMLInputElement): void {
    if (!this.address()) return;
    this.tried.set(true);
    if (this.pairings.connect(this.address(), code.value.trim())) code.value = '';
  }

  /** 按钮随后收起，焦点交回文件列表。 */
  protected reconnect(): void {
    if (this.pairings.connect(this.address())) this.connected.emit();
  }

  protected register(): void {
    if (!this.computer()) this.known = new Set(this.volumes.computers().map(({ target }) => target.id));
    this.windows.open('settings', { section: 'remote-targets' });
  }
}

/** 正在进行和失败了的跨磁盘复制；每个 Finder 窗口都显示，关掉窗口不会中断。 */
@Component({
  selector: 'app-finder-transfers',
  host: { style: 'display: contents' },
  styles: `
    .transfer {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 10px;
      padding: 5px 12px;
      border-top: 0.5px solid var(--line);
      color: var(--txt-2);
      font-size: 11.5px;
    }
    .nm {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      color: var(--txt);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    progress {
      flex: 1 1 100px;
      min-width: 60px;
    }
    .error {
      flex: 1 1 160px;
    }
  `,
  template: `
    @for (item of shown(); track item.id) {
      <div class="transfer" [attr.aria-label]="item.name" data-remote-transfer role="group">
        <span class="nm">{{ item.name }}</span>
        @if (item.error) {
          <span class="error" role="alert">{{ item.error }}</span>
          <button class="btn" (click)="files.retry(item.id)" tabindex="0" type="button">
            {{ i18n.t('apps.finder.remote.retry') }}
          </button>
          <button class="btn" (click)="files.dismiss(item.id)" tabindex="0" type="button">
            {{ i18n.t('apps.finder.remote.dismiss') }}
          </button>
        } @else {
          <progress
            [attr.aria-label]="i18n.t('apps.finder.remote.copying', { name: item.name })"
            [max]="item.total || 1"
            [value]="item.loaded"
          ></progress>
          <span>{{ size(item.loaded) }} / {{ size(item.total) }}</span>
          <button class="btn" (click)="files.cancel(item.id)" tabindex="0" type="button">
            {{ i18n.t('apps.finder.cancel') }}
          </button>
        }
      </div>
    }
  `
})
export class FinderTransfers {
  protected readonly files = inject(RemoteFiles);
  protected readonly i18n = useI18n();
  protected readonly size = formatSize;
  protected readonly shown = computed(() => this.files.transfers().filter(({ shown }) => shown));
}
