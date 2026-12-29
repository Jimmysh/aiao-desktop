/** 画面上的一点：画面像素，连同它所在的那一帧。被控端按那一帧的取景换算成屏幕位置。 */
interface ScreenPoint {
  readonly frame: number;
  readonly x: number;
  readonly y: number;
}

/** `inside`：在窗口里或它弹出的菜单里，不是四周的留白。 */
export interface LocatedPoint extends ScreenPoint {
  readonly inside: boolean;
}

/** 发给被控端的输入，格式由网关的 `screen-input.mjs` 核对。`modifiers` 按位：Shift 1、Control 2、Option 4、Command 8。 */
export type ScreenInput =
  | (ScreenPoint & {
      readonly type: 'pointer';
      readonly action: 'move' | 'down' | 'up';
      readonly button: number;
      readonly modifiers: number;
    })
  | (ScreenPoint & {
      readonly type: 'wheel';
      readonly dx: number;
      readonly dy: number;
      readonly modifiers: number;
    })
  | { readonly type: 'key'; readonly code: string; readonly down: boolean; readonly modifiers: number }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'release' };

export interface RemoteInputHost {
  /** 鼠标在画面的哪里，按现在显示的这一帧算。 */
  locate(event: MouseEvent): LocatedPoint;
  send(input: ScreenInput): void;
  /** 就要在这里按下；本机输入法的候选框先放到这附近。 */
  pressed(event: MouseEvent): void;
  /** 本机输入法开始或结束组字。 */
  composing(active: boolean): void;
  /** 用户按了退出键：把焦点交还桌面。 */
  exit(): void;
}

export interface RemoteInputElements {
  /** 画面，以及从窗口里伸出来的菜单：上面的鼠标全部交给远程窗口。 */
  readonly surfaces: readonly HTMLElement[];
  /** 盖在远程标题栏上的一条：拖动它是移动桌面窗口，双击是填满桌面，其余照样交给远程窗口。 */
  readonly strip: HTMLElement;
  readonly field: HTMLTextAreaElement;
}

export const COMMAND = 8;
/** 每段最多 32 个字符：最坏情况是 64 个 UTF-16 码元，正好是网关的单条上限。 */
const TEXT_CHUNK = /[\s\S]{1,32}/gu;
const LINE_PIXELS = 16;
/** 按下到松开移动不到这么多像素，算点击而不是拖动窗口（与窗口框架一致）。 */
const TAP_SLOP = 2;
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'FnLock']);

type Modified = Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>;
const modifiersOf = ({ shiftKey, ctrlKey, altKey, metaKey }: Modified): number =>
  Number(shiftKey) | (Number(ctrlKey) << 1) | (Number(altKey) << 2) | (Number(metaKey) << 3);

/** 退出键：⇧Esc。单独的 Esc 要留给远程应用关菜单和对话框。 */
const isExit = (event: KeyboardEvent): boolean => event.key === 'Escape' && modifiersOf(event) === 1;

/** 会变成文字的按键交给输入框，由本机的键盘布局和输入法处理；其余按键位发送。 */
const isText = (event: KeyboardEvent): boolean =>
  !event.metaKey && !event.ctrlKey && (event.key.length === 1 || event.key === 'Dead');

/**
 * 把画面上的鼠标和输入框里的键盘变成远程输入（ADESK-US-220 阶段 B）。
 * 键盘落在画布旁的一个输入框里：中文在本机组好字再整段发出，不依赖被控端的输入法；Tab 与 Esc 也归远程应用，
 * 所以用固定的 ⇧Esc 退出。失焦、页面切到后台或停止时要求被控端松开全部按键和鼠标键，被控端自己也会松开。
 */
export class RemoteInput {
  private readonly lifetime = new AbortController();
  private readonly held = new Set<string>();
  /** 已经告诉被控端按下、还没松开的鼠标键。 */
  private readonly pressed = new Set<number>();
  private readonly field: HTMLTextAreaElement;
  /** 上次全部松开之后发过输入，被控端可能还按着什么。 */
  private touched = false;
  private last?: { readonly clientX: number; readonly clientY: number; readonly point: LocatedPoint };
  private tapped?: MouseEvent;
  private move?: MouseEvent;
  private wheel?: { readonly event: WheelEvent; dx: number; dy: number };
  private request = 0;
  private composing = false;

  constructor(
    { surfaces, strip, field }: RemoteInputElements,
    private readonly host: RemoteInputHost
  ) {
    this.field = field;
    const { signal } = this.lifetime;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement,
      type: K,
      run: (event: HTMLElementEventMap[K]) => void
    ): void => target.addEventListener(type, run, { signal, passive: false });
    for (const surface of surfaces) {
      on(surface, 'pointerdown', event => surface.setPointerCapture(event.pointerId));
      on(surface, 'pointercancel', () => this.release());
      on(surface, 'mousedown', event => this.press(event));
    }
    on(strip, 'mousedown', event => {
      if (event.button) return this.press(event);
      event.preventDefault();
      this.tapped = event;
      this.field.focus({ preventScroll: true });
    });
    on(strip, 'click', event => this.tap(event));
    for (const area of [...surfaces, strip]) {
      on(area, 'mousemove', event => {
        if (area !== strip || !event.buttons) this.queue(() => (this.move = event));
      });
      on(area, 'wheel', event => this.scroll(event));
      on(area, 'contextmenu', event => {
        event.preventDefault();
        event.stopPropagation();
      });
    }
    // 按下之后菜单可能已经收起，松开时鼠标下面是别的东西。
    window.addEventListener('mouseup', event => this.lift(event), { signal, capture: true });
    on(field, 'keydown', event => this.keyDown(event));
    on(field, 'keyup', event => this.keyUp(event));
    on(field, 'input', event => {
      if (!(event as InputEvent).isComposing) this.commit();
    });
    on(field, 'compositionstart', () => this.compose(true));
    on(field, 'compositionend', () => {
      this.compose(false);
      this.commit();
    });
    on(field, 'blur', () => this.release());
    document.addEventListener('visibilitychange', () => document.hidden && this.release(), { signal });
  }

  /** 停止采集输入，并让被控端松开还按着的键。 */
  close(): void {
    this.release();
    this.lifetime.abort();
  }

  /** 菜单里的「发送按键」：浏览器或系统自己占用、按了到不了这里的快捷键。键盘没有交给远程窗口时，发完就松手。 */
  pressKey(code: string, modifiers: number): void {
    this.stroke(code, modifiers);
    if (document.activeElement !== this.field) this.release();
  }

  private stroke(code: string, modifiers: number): void {
    this.send({ type: 'key', code, down: true, modifiers });
    this.send({ type: 'key', code, down: false, modifiers });
  }

  private send(input: ScreenInput): void {
    this.touched = input.type !== 'release';
    this.host.send(input);
  }

  private release(): void {
    cancelAnimationFrame(this.request);
    this.request = 0;
    this.move = this.wheel = undefined;
    this.held.clear();
    this.pressed.clear();
    if (this.touched) this.send({ type: 'release' });
  }

  /**
   * 松开时指针没动过就沿用按下时的位置：按下右键弹出菜单会让画面变大，重新换算会落到别处，误选一条命令。
   */
  private locate(event: MouseEvent, settled = false): LocatedPoint {
    const { clientX, clientY } = event;
    if (settled && this.last?.clientX === clientX && this.last.clientY === clientY) return this.last.point;
    const point = this.host.locate(event);
    this.last = { clientX, clientY, point };
    return point;
  }

  private pointer(action: 'move' | 'down' | 'up', button: number, { frame, x, y }: ScreenPoint, event: MouseEvent) {
    this.send({ type: 'pointer', action, button, frame, x, y, modifiers: modifiersOf(event) });
  }

  /** 移动和滚动每个动画帧最多发一次；按下、松开和按键之前先把攒着的发出去，先后不乱。 */
  private queue(add: () => void): void {
    add();
    this.request ||= requestAnimationFrame(() => this.flush());
  }

  private flush(): void {
    cancelAnimationFrame(this.request);
    this.request = 0;
    const { move, wheel } = this;
    this.move = this.wheel = undefined;
    if (move) {
      const point = this.locate(move);
      if (move.buttons || point.inside) this.pointer('move', 0, point, move);
    }
    if (!wheel) return;
    const { frame, x, y, inside } = this.locate(wheel.event);
    const { dx, dy } = wheel;
    if (inside) this.send({ type: 'wheel', frame, x, y, dx, dy, modifiers: modifiersOf(wheel.event) });
  }

  private press(event: MouseEvent): void {
    // 焦点要落在输入框里，不能被画布抢走；正在组的字先上屏，不跟到新的位置。
    event.preventDefault();
    this.flush();
    const point = this.locate(event);
    if (event.button > 2 || !point.inside) return;
    if (this.composing) this.field.blur();
    this.host.pressed(event);
    this.field.focus({ preventScroll: true });
    this.pressed.add(event.button);
    this.pointer('down', event.button, point, event);
  }

  private lift(event: MouseEvent): void {
    if (!this.pressed.has(event.button)) return;
    this.flush();
    this.pressed.delete(event.button);
    this.pointer('up', event.button, this.locate(event, true), event);
  }

  /** 标题栏上没有拖动的一次点击，按下和松开一起补给远程窗口；双击留给桌面窗口。 */
  private tap(event: MouseEvent): void {
    const { tapped } = this;
    this.tapped = undefined;
    if (!tapped || event.detail > 1) return;
    if (Math.hypot(event.clientX - tapped.clientX, event.clientY - tapped.clientY) >= TAP_SLOP) return;
    this.press(event);
    this.lift(event);
  }

  private scroll(event: WheelEvent): void {
    event.preventDefault();
    // 双指捏合在浏览器里是带 Control 的滚轮，不是滚动。
    if (event.ctrlKey) return;
    const unit = [1, LINE_PIXELS, innerHeight][event.deltaMode];
    this.queue(() => {
      const { dx, dy } = this.wheel ?? { dx: 0, dy: 0 };
      this.wheel = { event, dx: dx + event.deltaX * unit, dy: dy + event.deltaY * unit };
    });
  }

  private keyDown(event: KeyboardEvent): void {
    // 桌面自己的快捷键不能同时触发。
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229 || isText(event)) return;
    event.preventDefault();
    if (isExit(event)) {
      this.release();
      return this.host.exit();
    }
    if (MODIFIER_KEYS.has(event.key)) return;
    this.flush();
    const { code } = event;
    const modifiers = modifiersOf(event);
    // 按住 ⌘ 时 macOS 上的浏览器常常不报其他键的松开，所以按下后立刻松开。
    if (event.metaKey) return this.stroke(code, modifiers);
    this.held.add(code);
    this.send({ type: 'key', code, down: true, modifiers });
  }

  private keyUp(event: KeyboardEvent): void {
    event.stopPropagation();
    if (!this.held.delete(event.code)) return;
    this.send({ type: 'key', code: event.code, down: false, modifiers: modifiersOf(event) });
  }

  private compose(composing: boolean): void {
    this.composing = composing;
    this.host.composing(composing);
  }

  private commit(): void {
    const text = this.field.value;
    this.field.value = '';
    for (const [chunk] of text.matchAll(TEXT_CHUNK)) this.send({ type: 'text', text: chunk });
  }
}
