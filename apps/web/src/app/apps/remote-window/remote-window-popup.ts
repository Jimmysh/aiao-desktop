import type { Box, Pane, ScreenScene } from './remote-window-shape';

const MARGIN = 4;

const unionOf = (panes: readonly Pane[]): Box => {
  const left = Math.min(...panes.map(([x]) => x));
  const top = Math.min(...panes.map(([, y]) => y));
  return [
    left,
    top,
    Math.max(...panes.map(([x, , width]) => x + width)) - left,
    Math.max(...panes.map(([, y, , height]) => y + height)) - top
  ];
};

/**
 * 远程窗口弹出的菜单（ADESK-US-220）：画在最上层，可以伸出桌面窗口，和本机应用的菜单一样。
 * 贴着浏览器边缘放不下时往回挪一点，所以点在哪里要问 {@link pointAt}。
 */
export class RemotePopup {
  private area: Box = [0, 0, 0, 0];
  private request = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** 远程窗口左上角现在在页面的哪里，以及每点多少 CSS 像素。 */
    private readonly origin: () => { readonly left: number; readonly top: number; readonly zoom: number }
  ) {}

  close(): void {
    cancelAnimationFrame(this.request);
    this.request = 0;
    if (this.canvas.matches(':popover-open')) this.canvas.hidePopover();
  }

  /** 页面上的一点在远程窗口的哪里，照它现在显示的位置算。 */
  pointAt(clientX: number, clientY: number): { readonly x: number; readonly y: number } {
    const { left, top } = this.canvas.getBoundingClientRect();
    const { zoom } = this.origin();
    return { x: this.area[0] + (clientX - left) / zoom, y: this.area[1] + (clientY - top) / zoom };
  }

  /** 只画菜单看得见的部分；画面没有透明通道，圆角以外是黑的，要裁掉。 */
  draw(frame: CanvasImageSource, { panes, scale, x, y }: ScreenScene): void {
    if (!panes.length) return this.close();
    const { canvas } = this;
    this.area = unionOf(panes);
    const [left, top, width, height] = this.area;
    const [w, h] = [Math.ceil(width * scale), Math.ceil(height * scale)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, w, h);
    context.save();
    context.beginPath();
    for (const [paneX, paneY, paneWidth, paneHeight, radius] of panes)
      context.roundRect(
        (paneX - left) * scale,
        (paneY - top) * scale,
        paneWidth * scale,
        paneHeight * scale,
        radius * scale
      );
    context.clip();
    context.drawImage(frame, Math.round((left - x) * scale), Math.round((top - y) * scale), w, h, 0, 0, w, h);
    context.restore();
    if (!canvas.matches(':popover-open')) canvas.showPopover();
    this.place();
    this.request ||= requestAnimationFrame(() => this.follow());
  }

  /** 菜单开着时桌面窗口可能在移动。 */
  private follow(): void {
    this.request = requestAnimationFrame(() => this.follow());
    this.place();
  }

  private place(): void {
    const { left, top, zoom } = this.origin();
    const [x, y, width, height] = this.area;
    const fit = (from: number, size: number, limit: number) => Math.max(MARGIN, Math.min(from, limit - MARGIN - size));
    Object.assign(this.canvas.style, {
      left: `${fit(left + x * zoom, width * zoom, innerWidth)}px`,
      top: `${fit(top + y * zoom, height * zoom, innerHeight)}px`,
      width: `${width * zoom}px`,
      height: `${height * zoom}px`
    });
  }
}
