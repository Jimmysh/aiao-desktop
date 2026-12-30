// @vitest-environment happy-dom

import '@angular/compiler';

import { DOCUMENT } from '@angular/common';
import { Component, Input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Preferences } from '../data/preferences';
import type { DesktopAppDefinition } from '../services/desktop-apps';
import { DesktopWindow } from '../services/desktop-window';
import { DockState } from '../services/dock-state';
import { SystemState } from '../services/system-state';
import { WindowManager } from '../services/window-manager';
import { configureServices } from '../testing/angular';
import { WindowFrame } from './window-frame';
import { WindowStatus } from './window-status';

/* 这里的 vitest 是纯 JIT，没有 Angular CLI 给信号输入补 `@Input({ isSignal: true })` 的编译期转换。 */
Input({ isSignal: true } as unknown as Input)(WindowFrame.prototype, 'win');

const MENUBAR = 30;
const win = new DesktopWindow(
  'w1',
  { id: 'notes', name: 'Notes', minW: 300, minH: 200 } as unknown as DesktopAppDefinition,
  {},
  { left: 100, top: 100, width: 400, height: 300 }
);

@Component({ imports: [WindowFrame], template: '<app-window-frame [win]="win" />' })
class Desktop {
  readonly win = win;
}

async function setup() {
  configureServices([
    { provide: DOCUMENT, useValue: document },
    {
      provide: WindowManager,
      useValue: { focused: signal(win), menubarHeight: () => MENUBAR, zoomBox: vi.fn(), focus: vi.fn() }
    },
    { provide: DockState, useValue: {} },
    { provide: SystemState, useValue: { dockAutoHide: signal(false), dockPosition: signal('bottom') } },
    { provide: Preferences, useValue: { get: () => undefined } }
  ]);
  TestBed.overrideComponent(WindowStatus, {
    set: { imports: [], template: '', templateUrl: undefined, styleUrl: undefined }
  });
  const fixture = TestBed.createComponent(Desktop);
  document.body.append(fixture.nativeElement);
  await fixture.whenStable();
  const host = document.getElementById('w1')!;
  /* happy-dom 不排版：尺寸照内联样式给。 */
  const size = (name: 'left' | 'top' | 'width' | 'height') => ({ get: () => parseFloat(host.style[name]) || 0 });
  Object.defineProperties(host, {
    offsetLeft: size('left'),
    offsetTop: size('top'),
    offsetWidth: size('width'),
    offsetHeight: size('height')
  });
  return { fixture, host };
}

describe('跟着内容改大小的窗口（ADESK-US-220）', () => {
  afterEach(() => {
    document.body.replaceChildren();
    TestBed.resetTestingModule();
  });

  it('改成内容要的大小，左上角不动；放不下时缩到桌面以内；填满桌面时不动', async () => {
    const { fixture, host } = await setup();
    win.frame!.resizeTo(484, 444);
    expect(win.box()).toEqual({ left: 100, top: 100, width: 484, height: 444 });
    win.frame!.resizeTo(innerWidth - 40, 444);
    expect(win.box()).toEqual({ left: 40, top: 100, width: innerWidth - 40, height: 444 });
    win.frame!.resizeTo(5000, 4000);
    expect(win.box()).toEqual({ left: 0, top: MENUBAR, width: innerWidth, height: innerHeight - MENUBAR });
    const before = win.box();
    win.zoomed.set(true);
    win.frame!.resizeTo(300, 300);
    expect(win.box()).toEqual(before);
    win.zoomed.set(false);
    win.radius.set(17);
    await fixture.whenStable();
    expect(host.style.getPropertyValue('--win-radius')).toBe('17px');
  });

  it('拖动缩放把手期间，内容改了最小尺寸立即生效；松手后才算拖完', async () => {
    const { host } = await setup();
    win.frame!.resizeTo(400, 300);
    const { left, top } = win.box();
    const send = (target: EventTarget, type: string, clientX: number, clientY: number) =>
      target.dispatchEvent(new PointerEvent(type, { clientX, clientY, button: 0, bubbles: true }));
    send(host.querySelector('.rz-se')!, 'pointerdown', left + 400, top + 300);
    expect(win.resizing()).toBe(true);
    send(window, 'pointermove', left + 10, top + 10);
    expect([host.style.width, host.style.height]).toEqual(['300px', '200px']);
    win.minWidth = 350;
    send(window, 'pointermove', left + 11, top + 10);
    expect(host.style.width).toBe('350px');
    send(window, 'pointerup', left + 11, top + 10);
    expect([win.resizing(), win.box().width]).toEqual([false, 350]);
  });
});
