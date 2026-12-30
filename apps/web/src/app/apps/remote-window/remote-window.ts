import { Component, inject } from '@angular/core';

import { DesktopWindow } from '../../services/desktop-window';
import { RemoteAppWindow } from './remote-app-window';
import { RemoteLauncher } from './remote-launcher';

/**
 * 「远程窗口」与「远程微信」共用的入口（ADESK-US-220、ADESK-US-227）。从启动台打开「远程窗口」是应用列表；
 * 点了列表里的应用，或直接打开「远程微信」，窗口就是那个应用，用起来和本机应用一样。
 */
@Component({
  selector: 'app-remote-window',
  imports: [RemoteAppWindow, RemoteLauncher],
  styles: ':host { display: contents; }',
  template: `
    @if (single) {
      <app-remote-app-window />
    } @else {
      <app-remote-launcher />
    }
  `
})
export class RemoteWindowApp {
  private readonly window = inject(DesktopWindow);
  /** 一个窗口从开到关只做其中一样。 */
  protected readonly single = this.window.appId === 'remote-wechat' || !!this.window.options.remoteWindow;
}
