// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMMAND, RemoteInput, type ScreenInput } from './remote-window-input';

describe('RemoteInput', () => {
  const sent: ScreenInput[] = [];
  const exit = vi.fn();
  let frame = 5;
  let canvas: HTMLElement;
  let strip: HTMLElement;
  /** 每个 CSS 像素两个画面像素，画面 400×200 个 CSS 像素，左上角在 (100, 70)。 */
  let scale = 2;
  const pressed = vi.fn();
  const composing = vi.fn();
  let field: HTMLTextAreaElement;
  let input: RemoteInput;
  let tick: FrameRequestCallback | undefined;

  beforeEach(() => {
    sent.length = 0;
    exit.mockClear();
    pressed.mockClear();
    composing.mockClear();
    scale = 2;
    frame = 5;
    tick = undefined;
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
      tick = run;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => (tick = undefined));
    canvas = document.createElement('div');
    strip = document.createElement('div');
    field = document.createElement('textarea');
    document.body.append(canvas, strip, field);
    canvas.setPointerCapture = vi.fn();
    input = new RemoteInput(
      { surfaces: [canvas], strip, field },
      {
        locate: ({ clientX, clientY }) => ({
          frame,
          x: (clientX - 100) * scale,
          y: (clientY - 70) * scale,
          inside: clientX >= 100 && clientX < 500 && clientY >= 70 && clientY < 270
        }),
        send: message => sent.push(message),
        pressed,
        composing,
        exit
      }
    );
  });
  afterEach(() => {
    input.close();
    canvas.remove();
    strip.remove();
    field.remove();
    vi.unstubAllGlobals();
  });

  const paint = () => tick?.(0);
  const mouse = (type: string, clientX: number, clientY: number, init: MouseEventInit = {}, on = canvas) => {
    const event = new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true, ...init });
    on.dispatchEvent(event);
    return event;
  };
  const key = (type: string, key: string, code: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true, ...init });
    field.dispatchEvent(event);
    return event;
  };
  const type = (text: string) => {
    field.value = text;
    field.dispatchEvent(new InputEvent('input'));
  };

  it('点击带上所在的帧和画面位置，键盘随之交给远程窗口；留白处的点击不发', () => {
    mouse('mousedown', 300, 170);
    mouse('mouseup', 300, 170);
    expect(sent).toEqual([
      { type: 'pointer', action: 'down', button: 0, frame: 5, x: 400, y: 200, modifiers: 0 },
      { type: 'pointer', action: 'up', button: 0, frame: 5, x: 400, y: 200, modifiers: 0 }
    ]);
    expect(document.activeElement).toBe(field);
    expect(pressed).toHaveBeenCalledOnce();
    sent.length = 0;
    mouse('mousedown', 300, 40);
    mouse('mouseup', 300, 40);
    expect(sent).toEqual([]);
  });

  it('按下右键后画面变大，原地松开仍算在按下的位置；再次点击按新的画面换算', () => {
    mouse('mousedown', 300, 170, { button: 2, shiftKey: true });
    frame = 6;
    scale = 4;
    mouse('mouseup', 300, 170, { button: 2 });
    expect(sent.at(-1)).toMatchObject({ action: 'up', button: 2, frame: 5, x: 400, y: 200 });
    expect(sent[0]).toMatchObject({ modifiers: 1 });
    mouse('mousedown', 300, 170);
    expect(sent.at(-1)).toMatchObject({ action: 'down', frame: 6, x: 800, y: 400 });
  });

  it('移动和滚动每帧合并成一次，点击之前先送出；按住时拖出画面仍然跟着走', () => {
    mouse('mousemove', 110, 80);
    mouse('mousemove', 120, 90);
    expect(sent).toEqual([]);
    mouse('mousedown', 130, 100);
    expect(sent.map(item => 'action' in item && [item.action, item.x, item.y])).toEqual([
      ['move', 40, 40],
      ['down', 60, 60]
    ]);
    mouse('mousemove', 50, 100, { buttons: 1 });
    paint();
    expect(sent.at(-1)).toMatchObject({ action: 'move', x: -100, y: 60 });
    mouse('mousemove', 50, 100);
    paint();
    expect(sent).toHaveLength(3);
    for (const deltaY of [3, 4]) {
      const wheel = new WheelEvent('wheel', { clientX: 300, clientY: 170, deltaX: 1, deltaY, cancelable: true });
      canvas.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(true);
    }
    paint();
    expect(sent.at(-1)).toEqual({ type: 'wheel', frame: 5, x: 400, y: 200, dx: 2, dy: 7, modifiers: 0 });
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 9, ctrlKey: true, cancelable: true }));
    expect(tick).toBeUndefined();
  });

  it('标题栏上：没拖动的一次点击补给远程窗口，拖动和双击留给桌面窗口；悬停、滚动和右键照样转发', () => {
    mouse('mousedown', 200, 80, {}, strip);
    expect(document.activeElement).toBe(field);
    expect(sent).toEqual([]);
    mouse('mouseup', 200, 80, {}, strip);
    mouse('click', 200, 80, { detail: 1 }, strip);
    expect(sent.map(item => 'action' in item && [item.action, item.x, item.y])).toEqual([
      ['down', 200, 20],
      ['up', 200, 20]
    ]);
    mouse('mousedown', 200, 80, {}, strip);
    mouse('click', 200, 80, { detail: 2 }, strip);
    mouse('mousedown', 200, 80, {}, strip);
    mouse('mousemove', 260, 90, { buttons: 1 }, strip);
    mouse('click', 260, 90, { detail: 1 }, strip);
    paint();
    expect(sent).toHaveLength(2);
    mouse('mousemove', 210, 80, {}, strip);
    paint();
    expect(sent.at(-1)).toMatchObject({ action: 'move', x: 220, y: 20 });
    mouse('mousedown', 210, 80, { button: 2 }, strip);
    mouse('mouseup', 210, 80, { button: 2 }, strip);
    expect(sent.slice(-2)).toMatchObject([
      { action: 'down', button: 2 },
      { action: 'up', button: 2 }
    ]);
  });

  it('按下之后菜单收起，在别的地方松开也算；没按下过的松开不发', () => {
    mouse('mousedown', 300, 170);
    mouse('mouseup', 300, 171, {}, document.body);
    mouse('mouseup', 300, 171, {}, document.body);
    expect(sent.map(item => 'action' in item && item.action)).toEqual(['down', 'up']);
  });

  it('文字走输入框：组字期间不发，上屏后整段发出，过长时分段且不拆开表情', () => {
    expect(key('keydown', 'a', 'KeyA').defaultPrevented).toBe(false);
    type('a');
    field.dispatchEvent(new CompositionEvent('compositionstart'));
    expect(composing).toHaveBeenLastCalledWith(true);
    field.value = 'nihao';
    field.dispatchEvent(new InputEvent('input', { isComposing: true }));
    key('keydown', 'Enter', 'Enter', { isComposing: true });
    expect(sent).toEqual([{ type: 'text', text: 'a' }]);
    field.value = '你好';
    field.dispatchEvent(new CompositionEvent('compositionend'));
    expect(sent.at(-1)).toEqual({ type: 'text', text: '你好' });
    expect(field.value).toBe('');
    expect(composing).toHaveBeenLastCalledWith(false);
    sent.length = 0;
    type('😀'.repeat(40));
    expect(sent.map(item => 'text' in item && [...item.text].length)).toEqual([32, 8]);
  });

  it('控制键和快捷键按键位发送，桌面收不到；按住 ⌘ 时按下即松开，单独的修饰键不发', () => {
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    expect(key('keydown', 'Tab', 'Tab').defaultPrevented).toBe(true);
    key('keyup', 'Tab', 'Tab');
    key('keydown', 'Meta', 'MetaLeft', { metaKey: true });
    key('keydown', 'c', 'KeyC', { metaKey: true });
    key('keyup', 'c', 'KeyC', { metaKey: true });
    key('keydown', 'Escape', 'Escape');
    document.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expect(sent).toEqual([
      { type: 'key', code: 'Tab', down: true, modifiers: 0 },
      { type: 'key', code: 'Tab', down: false, modifiers: 0 },
      { type: 'key', code: 'KeyC', down: true, modifiers: COMMAND },
      { type: 'key', code: 'KeyC', down: false, modifiers: COMMAND },
      { type: 'key', code: 'Escape', down: true, modifiers: 0 }
    ]);
    expect(exit).not.toHaveBeenCalled();
  });

  it('⇧Esc 交还键盘；失焦、指针中断和关闭都要求全部松开，没发过输入就不必', () => {
    field.focus();
    key('keydown', 'ArrowDown', 'ArrowDown');
    key('keydown', 'Escape', 'Escape', { shiftKey: true });
    expect(exit).toHaveBeenCalledOnce();
    expect(sent.slice(1)).toEqual([{ type: 'release' }]);
    key('keyup', 'ArrowDown', 'ArrowDown');
    field.blur();
    expect(sent).toHaveLength(2);
    mouse('mousedown', 300, 170);
    canvas.dispatchEvent(new Event('pointercancel'));
    expect(sent.at(-1)).toEqual({ type: 'release' });
    input.pressKey('KeyW', COMMAND);
    input.close();
    expect(sent.at(-1)).toEqual({ type: 'release' });
    const count = sent.length;
    mouse('mousedown', 300, 170);
    expect(sent).toHaveLength(count);
  });
});
