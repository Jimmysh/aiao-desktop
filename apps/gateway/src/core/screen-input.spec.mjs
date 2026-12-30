import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TEXT, readArrangement, readInput } from './screen-input.mjs';

const at = { frame: 7, x: 12.5, y: -3 };

test('鼠标、滚轮、按键、文字与全部松开换成采集程序的命令，多余字段不转发', () => {
  assert.deepEqual(readInput({ type: 'pointer', action: 'move', button: 0, ...at, modifiers: 3, extra: 1 }), {
    type: 'pointer',
    action: 'move',
    button: 0,
    ...at,
    modifiers: 3
  });
  assert.deepEqual(readInput({ type: 'wheel', ...at, dx: 0, dy: -40 }), {
    type: 'wheel',
    ...at,
    dx: 0,
    dy: -40,
    modifiers: 0
  });
  assert.deepEqual(readInput({ type: 'key', code: 'Enter', down: true }), {
    type: 'key',
    code: 36,
    down: true,
    modifiers: 0
  });
  assert.deepEqual(readInput({ type: 'text', text: '中文 a😀' }), { type: 'text', text: '中文 a😀' });
  assert.deepEqual(readInput({ type: 'release', text: 'x' }), { type: 'release' });
});

test('浏览器的中键和右键换成 macOS 的编号', () => {
  const buttons = [0, 1, 2].map(button => readInput({ type: 'pointer', action: 'down', button, ...at }).button);
  assert.deepEqual(buttons, [0, 2, 1]);
});

test('不认识或越界的输入一律不转发', () => {
  const pointer = { type: 'pointer', action: 'down', button: 0, ...at };
  const wheel = { type: 'wheel', ...at, dx: 0, dy: 1 };
  for (const input of [
    {},
    { type: 'constructor' },
    { type: 'shell', command: 'ls' },
    { ...pointer, action: 'click' },
    { ...pointer, button: 3 },
    { ...pointer, button: 'length' },
    { ...pointer, frame: -1 },
    { ...pointer, frame: 1.5 },
    { ...pointer, x: null },
    { ...pointer, y: 40_000 },
    { ...pointer, modifiers: 16 },
    { ...wheel, dy: '1' },
    { ...wheel, dx: 1e9 },
    { type: 'key', code: 'Power', down: true },
    { type: 'key', code: 'toString', down: true },
    { type: 'key', code: 'KeyA' },
    { type: 'key', code: 0, down: true },
    { type: 'text', text: '' },
    { type: 'text', text: 'a'.repeat(MAX_TEXT + 1) },
    { type: 'text', text: '\ud83d' }
  ])
    assert.equal(readInput(input), null, JSON.stringify(input));
});

test('对窗口本身只有改大小、最小化、还原、关闭；不认识或越界的一律不转发', () => {
  const resize = { action: 'resize', width: 800, height: 600, asked: 4 };
  assert.deepEqual(readArrangement({ kind: 'screen_arrange', ...resize, extra: 1 }), resize);
  for (const action of ['minimize', 'restore', 'close'])
    assert.deepEqual(readArrangement({ action, width: 1 }), { action });
  for (const arrangement of [
    {},
    { action: 'constructor' },
    { action: 'quit' },
    { ...resize, width: 0 },
    { ...resize, width: 40_000 },
    { ...resize, height: 600.5 },
    { ...resize, height: '600' },
    { ...resize, asked: -1 },
    { action: 'resize', width: 800, height: 600 }
  ])
    assert.equal(readArrangement(arrangement), null, JSON.stringify(arrangement));
});
