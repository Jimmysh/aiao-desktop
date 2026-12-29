import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Size } from './remote-window-shape';
import { SizeSync } from './remote-window-size';

const size = (width: number, height: number): Size => ({ width, height });

describe('SizeSync', () => {
  const ask = vi.fn();
  const apply = vi.fn();
  const limit = vi.fn();
  let sync: SizeSync;

  beforeEach(() => {
    vi.useFakeTimers();
    for (const mock of [ask, apply, limit]) mock.mockClear();
    sync = new SizeSync({ ask, apply, limit });
  });
  afterEach(() => {
    sync.close();
    vi.useRealTimers();
  });

  it('一开始以远程窗口为准，桌面窗口改成它那么大；改完不再来回请求', () => {
    sync.resized(size(980, 660));
    expect(ask).not.toHaveBeenCalled();
    sync.reported(size(1000, 700), true);
    expect(apply).toHaveBeenCalledExactlyOnceWith(size(1000, 700));
    sync.resized(size(1000, 700));
    expect(ask).not.toHaveBeenCalled();
    expect(sync.busy()).toBe(false);
  });

  it('桌面放不下时，请远程窗口缩小到放得下', () => {
    sync.reported(size(2000, 1200), true);
    sync.resized(size(1280, 800));
    expect(ask).toHaveBeenCalledExactlyOnceWith(size(1280, 800), 1);
    apply.mockClear();
    sync.reported(size(1280, 800), true, 1);
    expect(apply).not.toHaveBeenCalled();
    expect(sync.busy()).toBe(false);
  });

  it('拖动时同一时间只有一次请求，中间的大小跳过，最后一个一定会送到', () => {
    sync.reported(size(1000, 700), true);
    sync.resized(size(1000, 700));
    sync.hold(true);
    for (const width of [1010, 1020, 1030]) sync.resized(size(width, 700));
    expect(ask.mock.calls).toEqual([[size(1010, 700), 1]]);
    expect(sync.busy()).toBe(true);
    sync.reported(size(1005, 700), true);
    expect(ask).toHaveBeenCalledTimes(1);
    sync.reported(size(1010, 700), true, 1);
    expect(ask).toHaveBeenLastCalledWith(size(1030, 700), 2);
    sync.hold(false);
    expect(sync.busy()).toBe(true);
    apply.mockClear();
    sync.reported(size(1030, 700), true, 2);
    expect([sync.busy(), apply.mock.calls]).toEqual([false, []]);
  });

  it('远程应用不肯缩那么小：记住最小尺寸，松手后桌面窗口跟回它实际的大小', () => {
    sync.reported(size(1000, 700), true);
    sync.resized(size(1000, 700));
    apply.mockClear();
    sync.hold(true);
    sync.resized(size(300, 650));
    sync.reported(size(484, 650), true, 1);
    expect(limit).toHaveBeenLastCalledWith(size(484, 0));
    expect(apply).not.toHaveBeenCalled();
    sync.hold(false);
    expect(apply).toHaveBeenCalledExactlyOnceWith(size(484, 650));
    sync.resized(size(484, 650));
    sync.reported(size(320, 400), true);
    expect(limit).toHaveBeenLastCalledWith(size(320, 0));
  });

  it('不许改大小的窗口：不请求，松手后桌面窗口改回来', () => {
    sync.reported(size(280, 400), false);
    expect(limit).toHaveBeenLastCalledWith(size(280, 400));
    sync.resized(size(280, 400));
    sync.hold(true);
    sync.resized(size(500, 500));
    apply.mockClear();
    sync.hold(false);
    expect(ask).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledExactlyOnceWith(size(280, 400));
  });

  it('远程窗口自己变了大小，桌面窗口跟过去；一直没有回答时放弃等待', () => {
    sync.reported(size(1000, 700), true);
    sync.resized(size(1000, 700));
    apply.mockClear();
    sync.reported(size(800, 600), true);
    expect(apply).toHaveBeenCalledExactlyOnceWith(size(800, 600));
    sync.resized(size(800, 600));
    apply.mockClear();
    sync.resized(size(900, 600));
    sync.resized(size(950, 600));
    vi.advanceTimersByTime(1000);
    expect(ask.mock.calls).toEqual([
      [size(900, 600), 1],
      [size(950, 600), 2]
    ]);
    vi.advanceTimersByTime(1000);
    expect(apply).toHaveBeenCalledExactlyOnceWith(size(800, 600));
    expect(sync.busy()).toBe(false);
  });
});
