import { describe, expect, it } from 'vitest';

import type { RemoteEntry } from './remote-folder-protocol';
import {
  computerNode,
  expectedFile,
  folderNodes,
  localIdOf,
  localVersion,
  plainFolder,
  volumeNode,
  type UnsentFile
} from './remote-nodes';

const entry = (name: string, extra: Partial<RemoteEntry> = {}): RemoteEntry => ({
  id: name,
  share: 's',
  parent: 'src',
  name,
  path: `src/${name}`,
  kind: 'file',
  size: 10,
  modified: 1000,
  version: `v-${name}`,
  link: false,
  blocked: null,
  ...extra
});
const unsent = (name: string, state: UnsentFile['state']): UnsentFile => ({
  id: `id-${name}`,
  share: 's',
  path: `src/${name}`,
  state,
  size: 3
});
const DIR = ['Volumes', 'web', 'src'];

describe('远程条目变成 Finder 的节点', () => {
  it('带着路径、版本、大小和能不能改；远程的程序包只是文件夹', () => {
    const [app, file] = folderNodes([entry('b.txt'), entry('A.app', { kind: 'directory' })], DIR, true, []);
    expect(app).toMatchObject({ name: 'A.app', kind: 'folder', path: [...DIR, 'A.app'], children: [] });
    expect(file).toMatchObject({
      name: 'b.txt',
      path: [...DIR, 'b.txt'],
      bytes: 10,
      date: new Date(1000),
      remote: { writable: true, blocked: null, version: 'v-b.txt' }
    });
  });

  it('还没传过去的内容代替远程的版本；远程没有的也列出来', () => {
    const waiting = [unsent('a.txt', 'conflict'), unsent('new.txt', 'pending')];
    const nodes = folderNodes([entry('a.txt'), entry('.env', { blocked: 'locked' })], DIR, false, waiting);
    expect(nodes.map(({ name, bytes, hidden, remote }) => ({ name, bytes, hidden, ...remote }))).toEqual([
      { name: '.env', bytes: undefined, hidden: true, writable: false, blocked: 'locked', version: 'v-.env' },
      {
        name: 'a.txt',
        bytes: 3,
        hidden: false,
        writable: false,
        blocked: null,
        version: 'local-id-a.txt',
        unsent: 'conflict'
      },
      {
        name: 'new.txt',
        bytes: 3,
        hidden: false,
        writable: false,
        blocked: null,
        version: 'local-id-new.txt',
        unsent: 'pending'
      }
    ]);
  });

  it('电脑和它的共享没有路径，靠标识打开', () => {
    const node = computerNode('Mini', 't1', [{ id: 's1', name: 'web', writable: false }]);
    expect(node).toMatchObject({ name: 'Mini', path: null, remote: { target: 't1' } });
    expect(node.children?.[0]).toMatchObject({ name: 'web', path: null, remote: { target: 't1', share: 's1' } });
  });

  it('还没列出来时按路径给出条目', () => {
    expect(volumeNode('web', true)).toMatchObject({ path: ['Volumes', 'web'], kind: 'folder' });
    expect(plainFolder(DIR, true)).toMatchObject({ name: 'src', path: DIR, kind: 'folder' });
    expect(expectedFile([...DIR, 'a.txt'], false)).toMatchObject({ name: 'a.txt', kind: 'file' });
  });

  it('本机存的那一份有自己的版本写法', () => {
    expect(localIdOf(localVersion('x'))).toBe('x');
    expect(localIdOf('abc')).toBeNull();
  });
});
