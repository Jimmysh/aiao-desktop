import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { SeenVersions } from './remote-workspace-seen';

const stored = new Map<string, string>();

beforeEach(() => {
  stored.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value)
  });
});
afterEach(() => vi.unstubAllGlobals());

it('记住编辑器拿到的是哪一份；没打开过的项目不算变过', () => {
  const seen = new SeenVersions('p');
  expect(seen.stale('a.txt', 'v1')).toBe(false);
  seen.record([
    ['a.txt', 'v1'],
    ['旧 名字.txt', 'v2']
  ]);
  const again = new SeenVersions('p');
  expect(again.stale('a.txt', 'v1')).toBe(false);
  expect(again.stale('旧 名字.txt', 'v2')).toBe(false);
  expect(again.stale('a.txt', 'v2')).toBe(true);
  expect(again.stale('b.txt', 'v1')).toBe(true);
  expect(new SeenVersions('other').stale('a.txt', 'v2')).toBe(false);
});

it('存下来的内容里没有文件名', () => {
  new SeenVersions('p').record([['src/secret-plan.txt', 'v1']]);
  expect([...stored.values()].join()).not.toMatch(/secret|plan|v1/u);
});

it('浏览器不让存时照常使用', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    }
  });
  const seen = new SeenVersions('p');
  seen.record([['a.txt', 'v1']]);
  expect(seen.stale('a.txt', 'v2')).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
});
