import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
  viewChildren
} from '@angular/core';

import { Preferences } from '../../data/preferences';
import { useRemoteWindowI18n } from '../../i18n/remote-window-catalog';
import { DesktopMenus } from '../../services/desktop-menus';
import { DesktopWindow } from '../../services/desktop-window';
import { GatewayConnections } from '../../services/gateway-connections';
import { type MenuSection, section } from '../../services/menu';
import { RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { TrafficLights } from '../../shared/traffic-lights';
import { type RemoteWindowRow, RemoteWindowSession } from './remote-window-session';
import { type ScreenOpened, type ScreenShape, lightsOf } from './remote-window-shape';
import { RemoteWindowStage } from './remote-window-stage';
import { warmUpDecoder } from './remote-window-viewer';
import { RemoteWindowViews } from './remote-window-views';

const TARGET_KEY = 'remote-window:target';
const WECHAT_BUNDLE_ID = 'com.tencent.xinWeChat';
/** 浏览器或 macOS 自己占用、按了到不了网页的快捷键，由菜单代发（AC#16）。 */
const MENU_KEYS = [
  ['⌘W', 'KeyW'],
  ['⌘N', 'KeyN'],
  ['⌘T', 'KeyT'],
  ['⌘M', 'KeyM'],
  ['⌘H', 'KeyH'],
  ['⌘Q', 'KeyQ']
] as const;
/** 关远程窗口等多久；还没关掉，多半是那个应用在问要不要保存。 */
const CLOSE_TIMEOUT_MS = 1500;
/** 不能改大小的窗口（登录、扫码）关掉后，多久之内出现的窗口算是接替它的。 */
const SUCCESSOR_TIMEOUT_MS = 4000;
const SUCCESSOR_POLL_MS = 500;
const isText = (value: unknown): value is string => typeof value === 'string';
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 「远程窗口」内置应用（ADESK-US-220，D-36）：查看被控端本人开放的单个应用窗口；本人开启为「可操作」时，
 * 鼠标和键盘作用于这个窗口，用起来和本机应用一样，见 {@link RemoteWindowStage}。那个应用新开的窗口，在桌面上也是一个新窗口。
 * 开启只能在被控端的 Mica 里做；窗口标题、画面和按键只在内存里，本地只记上次选的目标。
 */
@Component({
  selector: 'app-remote-window',
  imports: [TrafficLights, RemoteWindowStage],
  providers: [RemoteTargets],
  templateUrl: './remote-window.html',
  styleUrl: './remote-window.scss'
})
export class RemoteWindowApp {
  private readonly registry = inject(RemoteTargets);
  private readonly gateways = inject(GatewayConnections);
  private readonly wm = inject(WindowManager);
  private readonly window = inject(DesktopWindow);
  private readonly views = inject(RemoteWindowViews);
  private readonly preferences = inject(Preferences);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly stage = viewChild.required(RemoteWindowStage);
  private readonly stopButton = viewChild<ElementRef<HTMLButtonElement>>('stopButton');
  private readonly connectionButton = viewChild<ElementRef<HTMLButtonElement>>('connectionButton');
  private readonly rows = viewChildren<ElementRef<HTMLButtonElement>>('rowButton');
  /** 应用关闭后不再安排焦点。 */
  private readonly lifetime = new AbortController();

  /** 只看这个应用的窗口；「远程窗口」自己从启动台打开时不限。 */
  private readonly bundleId = computed(
    () => this.window.remoteWindowRequest()?.bundleId ?? (this.wechat ? WECHAT_BUNDLE_ID : undefined)
  );
  /** 在另一个远程窗口里操作时新开出来的：只显示这一个窗口，它关了自己也关。 */
  private readonly only = this.window.remoteWindowRequest()?.window;
  /** 只看一个应用时，连上就直接打开它的窗口，和打开本机应用一样；用户回到窗口列表后不再自动打开。 */
  private readonly direct = signal(true);
  /** 正在直接打开：还没到要用户做选择或看说明的时候，先不显示连接和列表。 */
  private readonly arriving = computed(() => {
    if (!this.direct() || !this.bundleId()) return false;
    const status = this.session.status();
    if (status === 'connecting') return true;
    const [share, view] = [this.session.share(), this.session.view()];
    if (status !== 'connected' || view?.phase === 'ended' || share?.enabled === false) return false;
    if (view) return !!share && share.enabled && share.control && !this.settled();
    return !this.session.listError() && (this.session.listing() || !share || !!this.next(this.visibleWindows()));
  });
  /** 这个窗口已经出过画面：之后有没有工具栏只看知不知道窗口按钮在哪里。 */
  private readonly settled = signal(false);
  /** 正在看的窗口最近的样子；知道它的按钮在哪里之后才有。 */
  private shape: ScreenShape | null = null;
  /** 已经请远程窗口关闭过一次。 */
  private asked = false;

  protected readonly i18n = useRemoteWindowI18n();
  protected readonly session = new RemoteWindowSession(this.gateways);
  protected readonly wechat = this.window.appId === 'remote-wechat';
  protected readonly windowTitleKey = this.wechat ? 'apps.remoteWechat.name' : 'apps.remoteWindow.name';
  protected readonly visibleWindows = computed(() => {
    const windows = this.session.windows();
    const bundleId = this.bundleId();
    return bundleId ? windows.filter(row => row.bundleId === bundleId) : windows;
  });
  protected readonly appName = computed(
    () => this.window.remoteWindowRequest()?.name ?? this.i18n.t(this.windowTitleKey)
  );
  protected readonly emptyMessage = computed(() => {
    if (this.session.listing()) return 'apps.remoteWindow.loading';
    if (!this.wechat) return 'apps.remoteWindow.empty';
    return this.session.windows().some(row => !row.bundleId) ? 'apps.remoteWechat.update' : 'apps.remoteWechat.empty';
  });

  /** 全部登记目标；没登记「远程窗口」能力的列出来但不可选，并给出去登记的入口。 */
  protected readonly registered = this.registry.entries;
  protected readonly selectedTarget = signal('');
  protected readonly target = computed(() =>
    this.registry.entries().find(item => item.id === this.selectedTarget() && item.capabilities.includes('screen'))
  );
  /** 有目标没登记「远程窗口」能力：能力只能在登记时选，要说清楚得删了重来。 */
  protected readonly lacksAccess = computed(() =>
    this.registry.entries().some(item => !item.capabilities.includes('screen'))
  );
  protected readonly existingPairing = computed(() => {
    const target = this.target();
    return !!target && this.gateways.isPaired(target.address);
  });
  protected readonly showPairing = computed(
    () => !['connecting', 'connected', 'disconnected'].includes(this.session.status())
  );
  protected readonly targetName = computed(() => this.session.target()?.name ?? '');
  protected readonly until = computed(() => {
    const share = this.session.share();
    if (!share?.enabled) return null;
    const time = new Intl.DateTimeFormat(this.i18n.locale(), { timeStyle: 'short' }).format(share.expiresAt);
    return this.i18n.t('apps.remoteWindow.share.until', { time });
  });
  /** 窗口关了或应用退出就没有可重新打开的窗口，只能回列表。 */
  protected readonly reopenable = computed(() => {
    const view = this.session.view();
    return (
      view?.phase === 'ended' && !!this.session.share()?.enabled && !['closed', 'quit'].includes(view.reason ?? '')
    );
  });
  /** 画面占满整个桌面窗口，没有工具栏：可以操作，并且知道远程窗口的按钮在哪里，能把桌面窗口的按钮盖上去。 */
  protected readonly bare = computed(
    () => this.arriving() || (this.session.control() && !!lightsOf(this.session.shape()?.buttons ?? []))
  );
  constructor() {
    const menus = inject(DesktopMenus);
    this.window.setMenus(computed(() => this.menus(menus)));
    inject(DestroyRef).onDestroy(() => {
      this.lifetime.abort();
      this.views.forget(this.window.id);
      this.session.close();
    });
    if (this.only !== undefined) this.window.confirmClose = () => this.closeRemote();
    effect(() => {
      if (this.session.connected()) warmUpDecoder();
    });
    this.arrive();
    effect(() => {
      const shape = this.session.shape();
      if (shape && lightsOf(shape.buttons)) this.shape = shape;
    });
    effect(() => {
      const view = this.session.view();
      untracked(() => {
        if (view?.phase === 'live') this.settled.set(true);
        if (view?.phase === 'ended') this.departed(view.reason ?? '');
      });
    });
    this.registry.onRemoved(
      () => this.session.target()?.id,
      () => {
        this.selectedTarget.set('');
        this.session.resetPairing();
      }
    );
  }

  protected choose(id: string): void {
    this.selectedTarget.set(id);
    if (this.target()) void this.preferences.set(TARGET_KEY, id);
  }

  protected connect(code: HTMLInputElement): void {
    const value = code.value;
    code.value = '';
    void this.session.connect(this.target(), value);
  }

  protected openSettings(): void {
    this.wm.open('settings', { section: 'remote-targets' });
  }

  protected reason(code: string): string {
    return this.i18n.t(`apps.remoteWindow.reason.${code}`);
  }

  protected titleOf(row: RemoteWindowRow): string {
    return row.title || this.i18n.t('apps.remoteWindow.untitled');
  }

  /** 能操作时焦点随后直接进入画面；只看时交给「停止查看」：键盘用户随时能停，读屏也会念到当前是什么状态。 */
  protected open(row: RemoteWindowRow): void {
    const target = this.session.target();
    if (!target) return;
    this.settled.set(false);
    this.shape = null;
    this.asked = false;
    this.views.show(this.window.id, target.id, row.id);
    void this.session.open(row, {
      draw: (frame, width, height, scene) => this.stage().draw(frame, width, height, scene),
      opened: opened => this.reveal(opened)
    });
    const share = this.session.share();
    if (!share?.enabled || !share.control) this.focusNext(() => this.stopButton());
  }

  protected reopen(): void {
    const window = this.session.view()?.window;
    if (window) this.open(window);
  }

  /** 焦点先回到原来那一行；重新取的列表里没有它了，再交给第一行或连接按钮，不让焦点丢到桌面上。 */
  protected async stop(): Promise<void> {
    const id = this.session.view()?.window.id;
    this.direct.set(false);
    this.views.forget(this.window.id);
    const refreshed = this.session.closeView();
    const target = () =>
      this.rows()[this.visibleWindows().findIndex(row => row.id === id)] ?? this.rows()[0] ?? this.connectionButton();
    this.focusNext(target);
    await refreshed;
    if (this.lifetime.signal.aborted) return;
    this.focusNext(() => (document.activeElement === document.body ? target() : undefined));
  }

  /** 键盘交还桌面：有工具栏时到「停止查看」，没有时到窗口本身，再按 Tab 就是窗口的三颗按钮。 */
  protected leave(): void {
    (this.stopButton()?.nativeElement ?? this.host.closest<HTMLElement>('.win'))?.focus();
  }

  /** 找到目标就连接，连上就直接打开窗口；要配对码、没有开放，或列表是空的，就停下来让用户看到。 */
  private arrive(): void {
    const saved = this.preferences.get(TARGET_KEY, isText);
    if (saved) this.selectedTarget.set(saved);
    let served: unknown;
    effect(() => {
      const request = this.window.remoteWindowRequest();
      if (request) this.selectedTarget.set(request.targetId);
      const target = this.target();
      untracked(() => {
        const wanted = request ?? (this.wechat && this.session.status() === 'idle' ? target : undefined);
        if (!target || !wanted || served === wanted) return;
        served = wanted;
        // 已经开着这个应用的窗口，只是又点了一次它的图标。
        const view = this.session.view();
        const same = this.session.target()?.id === target.id && view?.window.bundleId === this.bundleId();
        if (same && view?.phase !== 'ended') return;
        if (request) this.window.title.set(request.name);
        this.direct.set(true);
        if (this.gateways.isPaired(target.address)) void this.session.connect(target, '');
      });
    });
    effect(() => {
      const share = this.session.share();
      const rows = this.visibleWindows();
      if (!this.direct() || !this.bundleId() || !share?.enabled || this.session.view()) return;
      untracked(() => {
        const row = this.next(rows);
        if (row) this.open(row);
      });
    });
  }

  /**
   * 该直接打开哪个窗口：列表里第一个还没有在桌面上打开的，在屏幕上的排在前面。
   * 新开出来的窗口已经指定了是哪一个，不等列表就打开。
   */
  private next(rows: readonly RemoteWindowRow[]): RemoteWindowRow | undefined {
    const { only: id } = this;
    if (id === undefined) {
      const target = this.session.target()?.id ?? '';
      return rows.find(row => [undefined, this.window.id].includes(this.views.find(target, row.id)));
    }
    const { w: width = 0, h: height = 0 } = this.window.options;
    const known = rows.find(row => row.id === id);
    return known ?? { id, app: this.appName(), bundleId: this.bundleId(), title: '', width, height };
  }

  /** 在远程窗口里操作时，那个应用新开了窗口：桌面上也开一个，位置和它在那边的相对位置一样。已经开着的调到前面。 */
  private reveal({ window, x, y, width, height }: ScreenOpened): void {
    const target = this.session.target();
    const bundleId = this.session.view()?.window.bundleId;
    if (!target || !bundleId) return;
    const shown = this.views.find(target.id, window);
    if (shown) {
      if (this.wm.get(shown)?.minimized()) this.wm.unminimize(shown);
      else this.wm.focus(shown);
      return;
    }
    const { left, top } = this.host.getBoundingClientRect();
    this.wm.open(this.window.appId, {
      force: true,
      w: width,
      h: height,
      at: { left: left + x, top: top + y },
      remoteWindow: { targetId: target.id, bundleId, name: this.session.view()!.window.app, window }
    });
  }

  /** 远程窗口没有了。像本机应用一样用的窗口跟着关掉；只看的，或从列表里挑的，留着说明等用户决定。 */
  private departed(reason: string): void {
    this.views.forget(this.window.id);
    const over = reason === 'closed' || (this.only !== undefined && reason === 'quit');
    if (!over || !this.direct() || !this.bundleId() || !this.shape) return;
    if (this.only === undefined && !this.shape.resizable) void this.succeed();
    else this.wm.close(this.window.id);
  }

  /** 不能改大小的窗口多半是登录或扫码，关掉之后主窗口才出来：等一等，接着显示它。 */
  private async succeed(): Promise<void> {
    const deadline = performance.now() + SUCCESSOR_TIMEOUT_MS;
    const ended = this.session.view();
    while (performance.now() < deadline) {
      await pause(SUCCESSOR_POLL_MS);
      await this.session.refresh();
      if (this.lifetime.signal.aborted || this.session.view() !== ended) return;
      const next = this.next(this.visibleWindows().filter(row => row.shown !== false));
      if (next) return this.open(next);
    }
    this.wm.close(this.window.id);
  }

  /** 关掉桌面上的窗口就是关掉那边的窗口。那边还没关（例如在问要不要保存）就先留着；再关一次就只关这边。 */
  private async closeRemote(): Promise<boolean> {
    if (this.asked || !this.session.shape()) return true;
    this.asked = true;
    this.session.arrange({ action: 'close' });
    const deadline = performance.now() + CLOSE_TIMEOUT_MS;
    while (performance.now() < deadline) {
      if (!this.session.shape()) return true;
      await pause(50);
    }
    return false;
  }

  /** 看着画面时多一个以应用命名的菜单：在看谁、能不能操作、怎么回列表；可操作时再加「发送按键」。放在「窗口」之前。 */
  private menus(menus: DesktopMenus): MenuSection[] {
    const sections = menus.standard(this.window.appId);
    const view = this.session.view();
    if (!view) return sections;
    const control = this.session.control();
    const t = this.i18n.t;
    const mode = t(control ? 'apps.remoteWindow.control' : 'apps.remoteWindow.viewOnly');
    const remote = section(t('apps.remoteWindow.menu'), [
      { head: `${this.targetName()} · ${mode}` },
      ...(control ? [{ id: 'exit', label: t('apps.remoteWindow.leave'), key: '⇧⎋', run: () => this.leave() }] : []),
      ...(this.only === undefined ?
        [{ id: 'back', label: t('apps.remoteWindow.back'), run: () => void this.stop() }]
      : [])
    ]);
    const keys = MENU_KEYS.map(([label, code]) => ({ id: code, label, run: () => this.stage().sendCommand(code) }));
    return sections.toSpliced(-2, 0, remote, ...(control ? [section(t('apps.remoteWindow.sendKeys'), keys)] : []));
  }

  private focusNext(find: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => find()?.nativeElement.focus(), { injector: this.injector });
  }
}
