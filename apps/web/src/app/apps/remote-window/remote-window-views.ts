import { Injectable } from '@angular/core';

/** 每个远程窗口在桌面上只开一个（ADESK-US-220）：记着它现在由哪个桌面窗口显示。 */
@Injectable({ providedIn: 'root' })
export class RemoteWindowViews {
  /** 桌面窗口的编号 → 它正在显示的远程窗口。 */
  private readonly shown = new Map<string, string>();

  show(desktopWindow: string, targetId: string, window: number): void {
    this.shown.set(desktopWindow, `${targetId} ${window}`);
  }

  forget(desktopWindow: string): void {
    this.shown.delete(desktopWindow);
  }

  /** 正在显示这个远程窗口的桌面窗口。 */
  find(targetId: string, window: number): string | undefined {
    const key = `${targetId} ${window}`;
    return [...this.shown].find(([, value]) => value === key)?.[0];
  }
}
