/** 单条文字的上限（UTF-16 码元）；更长的由桌面分段发送。 */
export const MAX_TEXT = 64;
const MAX_COORDINATE = 32_767;
const POINTER_ACTIONS = ['move', 'down', 'up'];
/** 浏览器的鼠标键编号（左、中、右）对应的 macOS 编号：中键和右键正好相反。 */
const BUTTONS = [0, 2, 1];

/** 浏览器的物理键位（`KeyboardEvent.code`）对应的 macOS 键码；不在表里的键不转发。 */
const KEY_CODES = {
  KeyA: 0,
  KeyS: 1,
  KeyD: 2,
  KeyF: 3,
  KeyH: 4,
  KeyG: 5,
  KeyZ: 6,
  KeyX: 7,
  KeyC: 8,
  KeyV: 9,
  IntlBackslash: 10,
  KeyB: 11,
  KeyQ: 12,
  KeyW: 13,
  KeyE: 14,
  KeyR: 15,
  KeyY: 16,
  KeyT: 17,
  Digit1: 18,
  Digit2: 19,
  Digit3: 20,
  Digit4: 21,
  Digit6: 22,
  Digit5: 23,
  Equal: 24,
  Digit9: 25,
  Digit7: 26,
  Minus: 27,
  Digit8: 28,
  Digit0: 29,
  BracketRight: 30,
  KeyO: 31,
  KeyU: 32,
  BracketLeft: 33,
  KeyI: 34,
  KeyP: 35,
  Enter: 36,
  KeyL: 37,
  KeyJ: 38,
  Quote: 39,
  KeyK: 40,
  Semicolon: 41,
  Backslash: 42,
  Comma: 43,
  Slash: 44,
  KeyN: 45,
  KeyM: 46,
  Period: 47,
  Tab: 48,
  Space: 49,
  Backquote: 50,
  Backspace: 51,
  Escape: 53,
  NumpadDecimal: 65,
  NumpadMultiply: 67,
  NumpadAdd: 69,
  NumpadDivide: 75,
  NumpadEnter: 76,
  NumpadSubtract: 78,
  NumpadEqual: 81,
  Numpad0: 82,
  Numpad1: 83,
  Numpad2: 84,
  Numpad3: 85,
  Numpad4: 86,
  Numpad5: 87,
  Numpad6: 88,
  Numpad7: 89,
  Numpad8: 91,
  Numpad9: 92,
  F5: 96,
  F6: 97,
  F7: 98,
  F3: 99,
  F8: 100,
  F9: 101,
  F11: 103,
  F10: 109,
  F12: 111,
  Home: 115,
  PageUp: 116,
  Delete: 117,
  F4: 118,
  End: 119,
  F2: 120,
  PageDown: 121,
  F1: 122,
  ArrowLeft: 123,
  ArrowRight: 124,
  ArrowDown: 125,
  ArrowUp: 126
};

const whole = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
const coordinate = value => Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE;
/** 位置总是和它所在的那一帧一起给：被控端按那一帧的取景换算，弹出菜单使画面变大时也不会错位。 */
const placed = ({ frame, x, y }) => whole(frame, 0xffff_ffff) && coordinate(x) && coordinate(y);

const readers = {
  pointer({ action, button, frame, x, y, modifiers }) {
    if (!POINTER_ACTIONS.includes(action) || !whole(button, 2) || !placed({ frame, x, y })) return null;
    return { type: 'pointer', action, button: BUTTONS[button], frame, x, y, modifiers };
  },
  wheel({ frame, x, y, dx, dy, modifiers }) {
    if (!placed({ frame, x, y }) || !coordinate(dx) || !coordinate(dy)) return null;
    return { type: 'wheel', frame, x, y, dx, dy, modifiers };
  },
  key({ code, down, modifiers }) {
    if (typeof code !== 'string' || !Object.hasOwn(KEY_CODES, code) || typeof down !== 'boolean') return null;
    return { type: 'key', code: KEY_CODES[code], down, modifiers };
  },
  text({ text }) {
    if (typeof text !== 'string' || !text || text.length > MAX_TEXT || !text.isWellFormed()) return null;
    return { type: 'text', text };
  },
  release: () => ({ type: 'release' })
};

const arrangements = {
  /** 改成多大（点）；`asked` 原样带回，桌面据此知道哪一次改完了。 */
  resize({ width, height, asked }) {
    if (![width, height].every(size => whole(size, MAX_COORDINATE) && size > 0) || !whole(asked, 0xffff_ffff))
      return null;
    return { action: 'resize', width, height, asked };
  },
  minimize: () => ({ action: 'minimize' }),
  restore: () => ({ action: 'restore' }),
  close: () => ({ action: 'close' })
};

/** 核对桌面对窗口本身的操作：改大小、最小化、还原、关闭；不合规返回 null，由调用方断开。 */
export function readArrangement(frame) {
  const { action } = frame;
  if (typeof action !== 'string' || !Object.hasOwn(arrangements, action)) return null;
  return arrangements[action](frame);
}

/**
 * 核对桌面发来的一条鼠标或键盘输入，换成采集程序认识的命令；不合规返回 null，由调用方断开。
 * `modifiers` 按位表示 Shift 1、Control 2、Option 4、Command 8，随每条输入一起给，被控端不会留下按住的修饰键。
 */
export function readInput(frame) {
  const { type, modifiers = 0 } = frame;
  if (typeof type !== 'string' || !Object.hasOwn(readers, type) || !whole(modifiers, 15)) return null;
  return readers[type]({ ...frame, modifiers });
}
