import { describe, expect, it } from 'vitest';

import { readEntry, readShares, readTree } from './remote-folder-protocol';

const ROW = {
  id: 'id-1',
  share: 'share-1',
  parent: 'src',
  name: 'main.ts',
  path: 'src/main.ts',
  kind: 'file',
  size: 12,
  modified: 1_700_000_000_000,
  updatedAt: '2026-12-30T00:00:00.000Z',
  version: 'c-1'
};

describe('远程条目', () => {
  it('读出一行，省略的字段用默认值', () => {
    expect(readEntry(ROW)).toEqual({ ...ROW, link: false, blocked: null });
    expect(readEntry({ ...ROW, link: true, blocked: 'locked' })).toMatchObject({ link: true, blocked: 'locked' });
  });

  it('路径必须就是所在文件夹加名字，不能指到别处', () => {
    expect(readEntry({ ...ROW, parent: '', path: 'main.ts' })?.path).toBe('main.ts');
    expect(readEntry({ ...ROW, path: '../main.ts' })).toBeNull();
    expect(readEntry({ ...ROW, name: 'a/b', path: 'src/a/b' })).toBeNull();
    expect(readEntry({ ...ROW, name: '', path: 'src/' })).toBeNull();
  });

  it('不认识的类型、原因和数字当作无效', () => {
    for (const broken of [
      { kind: 'socket' },
      { blocked: 'other' },
      { size: -1 },
      { size: Number.NaN },
      { modified: '1' },
      { version: 1 },
      { updatedAt: undefined }
    ])
      expect(readEntry({ ...ROW, ...broken })).toBeNull();
    expect(readEntry(null)).toBeNull();
  });
});

describe('共享列表', () => {
  it('读出名称和权限', () => {
    expect(
      readShares([
        { id: 'a', name: '项目', writable: true, extra: 1 },
        { id: 'b', name: 'Docs' }
      ])
    ).toEqual([
      { id: 'a', name: '项目', writable: true },
      { id: 'b', name: 'Docs', writable: false }
    ]);
  });

  it('有一项不对就整份不用', () => {
    expect(readShares({})).toBeNull();
    expect(readShares([null])).toBeNull();
    expect(readShares([{ id: 'a', name: '../x' }])).toBeNull();
  });
});

describe('文件夹清单', () => {
  const TREE = {
    repository: { path: 'site', branch: 'main' },
    files: [{ path: 'src/a.ts', size: 3, version: 'v1' }],
    count: 1,
    bytes: 3,
    largest: { path: 'src/a.ts', size: 3 },
    skipped: 2,
    partial: false
  };

  it('读出文件和所在的仓库', () => {
    expect(readTree(TREE)).toEqual({ ...TREE, repository: 'site' });
    expect(readTree({ ...TREE, repository: null, largest: null })).toMatchObject({ repository: null, largest: null });
  });

  it.each([
    null,
    { ...TREE, repository: {} },
    { ...TREE, files: {} },
    { ...TREE, files: [null] },
    { ...TREE, files: [{ path: '../secret', size: 3, version: 'v1' }] },
    { ...TREE, files: [{ path: '/etc/hosts', size: 3, version: 'v1' }] },
    { ...TREE, count: -1 },
    { ...TREE, largest: { path: '', size: 3 } },
    { ...TREE, partial: 'no' }
  ])('有一处不对就整份不用（%#）', value => {
    expect(readTree(value)).toBeNull();
  });
});
