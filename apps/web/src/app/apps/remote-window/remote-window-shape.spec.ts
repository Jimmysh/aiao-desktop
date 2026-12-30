import { describe, expect, it } from 'vitest';

import { lightsOf } from './remote-window-shape';

describe('lightsOf', () => {
  it('圆点按 macOS 的标准大小放在远程窗口三颗按钮的正中，间距照着它的来', () => {
    // 微信 4.2.2 与系统标准窗口的实测位置。
    expect(
      lightsOf([
        [4, 8, 16, 16],
        [22, 8, 16, 16],
        [40, 8, 16, 16]
      ])
    ).toEqual({ left: 6, top: 10, size: 12, gap: 6, width: 52, height: 16, bar: 32 });
    expect(
      lightsOf([
        [8, 8, 16, 16],
        [31, 8, 16, 16],
        [54, 8, 16, 16]
      ])
    ).toMatchObject({ left: 9, top: 9, size: 14, gap: 9, bar: 32 });
  });

  it('只有关闭按钮的窗口也行；一颗都没有就不盖', () => {
    expect(lightsOf([[8, 6, 14, 14], null, null])).toMatchObject({ size: 12, gap: 8, bar: 26 });
    expect(lightsOf([null, null, null])).toBeNull();
    expect(lightsOf([])).toBeNull();
  });
});
