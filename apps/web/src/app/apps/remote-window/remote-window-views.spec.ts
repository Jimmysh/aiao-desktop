import { describe, expect, it } from 'vitest';
import { RemoteWindowViews } from './remote-window-views';

describe('RemoteWindowViews（ADESK-US-220）', () => {
  it('记着每个远程窗口由哪个桌面窗口显示，换了窗口或关掉后不再找到原来的', () => {
    const views = new RemoteWindowViews();
    views.show('desk-1', 'mac', 7);
    views.show('desk-2', 'mac', 8);
    expect(views.find('mac', 7)).toBe('desk-1');
    expect(views.find('mac', 8)).toBe('desk-2');
    expect(views.find('other-mac', 7)).toBeUndefined();

    views.show('desk-1', 'mac', 9);
    expect(views.find('mac', 7)).toBeUndefined();
    expect(views.find('mac', 9)).toBe('desk-1');

    views.forget('desk-2');
    expect(views.find('mac', 8)).toBeUndefined();
  });
});
