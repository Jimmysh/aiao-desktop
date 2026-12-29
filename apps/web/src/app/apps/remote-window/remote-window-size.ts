import { signal } from '@angular/core';

import type { Size } from './remote-window-shape';

export interface SizeSyncHost {
  /** 请被控端把窗口改成这么大。 */
  ask(size: Size, asked: number): void;
  /** 把桌面窗口改成这么大；放不下时会小一些。 */
  apply(size: Size): void;
  /** 远程窗口最小能缩到多小。 */
  limit(min: Size): void;
}

const ANSWER_TIMEOUT_MS = 1000;
const same = (a: Size, b: Size): boolean => Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;

/**
 * 让桌面窗口和远程窗口一样大（ADESK-US-220）。用户改了桌面窗口就请远程窗口跟上，远程窗口自己变了桌面窗口就跟过去；
 * 远程应用说了算：它有自己的最小尺寸，也可能不许改。同一时间只有一次请求在路上，拖动时中间的大小直接跳过。
 */
export class SizeSync {
  private remote?: Size;
  private local?: Size;
  private min?: Size;
  private resizable = false;
  private held = false;
  private asked = 0;
  private flying?: { readonly asked: number; readonly size: Size; readonly timer: ReturnType<typeof setTimeout> };
  /** 远程窗口正在跟上，这时画面和桌面窗口不一样大是暂时的。 */
  readonly busy = signal(false);

  constructor(
    private readonly host: SizeSyncHost,
    private readonly timeoutMs = ANSWER_TIMEOUT_MS
  ) {}

  close(): void {
    clearTimeout(this.flying?.timer);
    this.flying = this.remote = this.local = this.min = undefined;
    this.busy.set(false);
  }

  /** 桌面窗口现在这么大。 */
  resized(size: Size): void {
    this.local = { width: Math.round(size.width), height: Math.round(size.height) };
    this.push();
    this.update();
  }

  /** 用户按住或放开了缩放把手；放开后才把桌面窗口改回远程窗口实际的大小。 */
  hold(held: boolean): void {
    this.held = held;
    this.settle();
  }

  /** 被控端报告的大小；带 `asked` 的是在回答那一次请求。 */
  reported(size: Size, resizable: boolean, asked?: number): void {
    this.resizable = resizable;
    this.remote = size;
    const { flying } = this;
    // 改到一半的大小不算数，等那一次的回答。
    if (flying && flying.asked !== asked) return;
    if (flying) this.answered(flying.size, size);
    this.learn(size);
    this.settle();
  }

  private answered(wanted: Size, actual: Size): void {
    clearTimeout(this.flying?.timer);
    this.flying = undefined;
    const min = this.min ?? { width: 0, height: 0 };
    this.limit({
      width: actual.width > wanted.width ? actual.width : min.width,
      height: actual.height > wanted.height ? actual.height : min.height
    });
    // 等回答期间桌面窗口又变了，接着改；没有变，就以远程窗口实际的大小为准。
    if (this.local && !same(this.local, wanted)) this.push();
  }

  /** 不许改大小的窗口就是这么大。远程窗口比记着的最小尺寸还小，说明那个尺寸已经不对了。 */
  private learn(size: Size): void {
    const { min } = this;
    if (!this.resizable) this.limit(size);
    else if (min) this.limit({ width: Math.min(min.width, size.width), height: Math.min(min.height, size.height) });
  }

  private limit(min: Size): void {
    if (this.min && same(this.min, min)) return;
    this.min = min;
    this.host.limit(min);
  }

  private push(): void {
    const { local, remote } = this;
    if (this.flying || !this.resizable || !local || !remote || same(local, remote)) return;
    const asked = ++this.asked;
    this.flying = { asked, size: local, timer: setTimeout(() => this.lost(), this.timeoutMs) };
    this.host.ask(local, asked);
  }

  private lost(): void {
    const wanted = this.flying?.size;
    this.flying = undefined;
    if (wanted && this.local && !same(this.local, wanted)) this.push();
    this.settle();
  }

  private settle(): void {
    this.update();
    const { local, remote } = this;
    if (this.busy() || !remote || (local && same(local, remote))) return;
    this.host.apply(remote);
  }

  private update(): void {
    this.busy.set(this.held || !!this.flying);
  }
}
