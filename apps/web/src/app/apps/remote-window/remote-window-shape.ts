/** 左、上、宽、高。 */
export type Box = readonly [number, number, number, number];

/** 菜单看得见的部分：左、上、宽、高、圆角半径。 */
export type Pane = readonly [number, number, number, number, number];

export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * 一帧画面拍的是哪一块。位置都是远程窗口里的点，从窗口左上角算；一个点按一个 CSS 像素显示。
 * 弹出菜单伸到窗口外面时，画面从更靠左上的 (`x`, `y`) 开始。
 */
export interface ScreenScene extends Size {
  /** 每点多少画面像素。 */
  readonly scale: number;
  readonly x: number;
  readonly y: number;
  /** 窗口自己弹出的菜单和面板，从前到后。 */
  readonly panes: readonly Pane[];
}

/** 远程窗口现在的样子。`asked` 是它在回答第几次改大小。 */
export interface ScreenShape extends Size {
  /** 关闭、最小化、缩放三颗按钮的位置；没有哪一颗就是空。 */
  readonly buttons: readonly (Box | null)[];
  readonly resizable: boolean;
  readonly minimizable: boolean;
  readonly radius: number | null;
  readonly asked?: number;
}

/** 在远程窗口里操作时，那个应用新开出来的窗口；位置从原来的窗口左上角算。 */
export interface ScreenOpened extends Size {
  readonly window: number;
  readonly x: number;
  readonly y: number;
}

/** 对远程窗口本身的操作，由网关的 `screen-input.mjs` 核对。 */
export type ScreenArrangement =
  | (Size & { readonly action: 'resize'; readonly asked: number })
  | { readonly action: 'minimize' | 'restore' | 'close' };

const numbers = (value: object, ...keys: string[]): boolean =>
  keys.every(key => Number.isFinite((value as Record<string, unknown>)[key]));
const isNumbers = (value: unknown, count: number): boolean =>
  Array.isArray(value) && value.length === count && value.every(Number.isFinite);
const isBox = (value: unknown): value is Box => isNumbers(value, 4);

export const isScene = (value: object): value is ScreenScene => {
  const { panes, scale, width, height } = value as Partial<ScreenScene>;
  return (
    numbers(value, 'x', 'y', 'scale', 'width', 'height') &&
    [scale!, width!, height!].every(size => size > 0) &&
    Array.isArray(panes) &&
    panes.every(pane => isNumbers(pane, 5) && pane[4] >= 0)
  );
};

export const isShape = (value: object): value is ScreenShape => {
  const { buttons, resizable, minimizable, radius, asked } = value as Partial<ScreenShape>;
  return (
    numbers(value, 'width', 'height') &&
    Array.isArray(buttons) &&
    buttons.every(button => button === null || isBox(button)) &&
    typeof resizable === 'boolean' &&
    typeof minimizable === 'boolean' &&
    (radius === null || Number.isFinite(radius)) &&
    (asked === undefined || Number.isSafeInteger(asked))
  );
};

export const isOpened = (value: object): value is ScreenOpened =>
  numbers(value, 'x', 'y', 'width', 'height') && Number.isSafeInteger((value as Partial<ScreenOpened>).window);

export const readCaret = (value: unknown): Box | null => (isBox(value) ? value : null);

/** 窗口按钮盖在远程窗口自己的按钮上：圆点多大、隔多远、第一颗放在哪里。 */
export interface Lights extends Size {
  readonly left: number;
  readonly top: number;
  readonly size: number;
  readonly gap: number;
  /** 标题栏有多高：按钮在标题栏里上下居中。 */
  readonly bar: number;
}

/** macOS 标准的圆点直径与间距；窗口按钮的可点范围比圆点大一圈。 */
export function lightsOf(buttons: readonly (Box | null)[]): Lights | null {
  const shown = buttons.filter(button => button !== null);
  const [first] = shown;
  if (!first) return null;
  const last = shown.at(-1)!;
  const pitch = shown.length > 1 ? (last[0] - first[0]) / (shown.length - 1) : 20;
  const size = pitch > 21 ? 14 : 12;
  const [x, y] = [first[0] + first[2] / 2, first[1] + first[3] / 2];
  return {
    left: x - size / 2,
    top: y - size / 2,
    size,
    gap: Math.max(4, pitch - size),
    width: last[0] + last[2] - first[0],
    height: first[3],
    bar: y * 2
  };
}
