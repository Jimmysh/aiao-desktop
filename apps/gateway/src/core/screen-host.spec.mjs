import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { screenHelper } from '../../test/support/screen-helper.mjs';
import { screenHost } from './screen-host.mjs';

async function start(t, mode) {
  const { path } = await screenHelper(t, mode);
  const host = screenHost(path);
  t.after(() => host.close());
  return host;
}

/** 收集一次采集的事件，按需等下一件。 */
function recorder() {
  const queue = [];
  let wake;
  const push = item => {
    queue.push(item);
    wake?.();
  };
  return {
    sink: {
      frame: frame => push(['frame', frame]),
      status: state => push(['status', state]),
      blocked: reason => push(['blocked', reason]),
      shape: (event, shape) => push([event, shape]),
      ended: reason => push(['ended', reason])
    },
    async next() {
      const late = AbortSignal.timeout(5000);
      while (!queue.length) {
        const { promise, resolve } = Promise.withResolvers();
        wake = resolve;
        late.addEventListener('abort', resolve, { once: true });
        await promise;
        late.throwIfAborted();
      }
      return queue.shift();
    }
  };
}

test('退出码 1 才算没有授权；程序不存在或出错时报不可用，不说成授权被撤', async t => {
  assert.equal(await (await start(t)).check(), true);
  assert.equal(await (await start(t, 'denied')).check(), false);
  const missing = screenHost('/nonexistent/mica-screen');
  await assert.rejects(missing.check());
  await assert.rejects(missing.request());
  await assert.rejects(missing.apps());
  await missing.close();
});

test('先列应用、后授权时，换一个采集进程再取窗口；授权撤掉又给回来也一样', async t => {
  const { path, granted, starts } = await screenHelper(t, 'later');
  const host = screenHost(path);
  t.after(() => host.close());
  assert.equal((await host.apps()).length, 2);
  assert.equal(await host.check(), false);
  await assert.rejects(host.windows(['a']));
  await writeFile(granted, '');
  assert.equal(await host.check(), true);
  assert.equal((await host.windows(['a'])).length, 1);
  assert.equal(await starts(), 2);

  await rm(granted);
  assert.equal(await host.check(), false);
  await writeFile(granted, '');
  assert.equal(await host.check(), true);
  assert.equal((await host.windows(['a'])).length, 1);
  assert.equal(await starts(), 3, '授权撤掉过，旧进程不能再用');
});

test('没查到授权变化、但采集进程一直失败时，下一次请求换一个进程', async t => {
  const { path, granted } = await screenHelper(t, 'later');
  await writeFile(granted, '');
  const host = screenHost(path);
  t.after(() => host.close());
  assert.equal(await host.check(), true);
  await rm(granted);
  await assert.rejects(host.windows(['a']));
  await writeFile(granted, '');
  assert.equal((await host.windows(['a'])).length, 1);
});

test('采集以不可用结束、但进程还在时，下一次请求也换一个进程', async t => {
  const { path, starts } = await screenHelper(t);
  const host = screenHost(path);
  t.after(() => host.close());
  assert.equal(await host.check(), true);
  assert.equal((await host.windows(['a'])).length, 1);
  assert.equal((await host.windows(['a'])).length, 1);
  assert.equal(await starts(), 1, '没有失败过就一直用同一个');
  const record = recorder();
  host.capture({ window: 500, app: 'a' }, record.sink);
  assert.deepEqual(await record.next(), ['ended', 'unavailable']);
  assert.equal((await host.windows(['a'])).length, 1);
  assert.equal(await starts(), 2);
});

test('应用与窗口按请求对回；同时发出的请求互不串', async t => {
  const host = await start(t);
  const [apps, first, second] = await Promise.all([host.apps(), host.windows(['a']), host.windows(['b', 'c'])]);
  assert.equal(apps.length, 2);
  assert.deepEqual(
    [first, second].map(rows => rows.map(row => row.app)),
    [['a'], ['b', 'c']]
  );
});

test('装着的应用、拖进来的文件和图标都由采集程序认；打不开的应用报不可用', async t => {
  const host = await start(t);
  assert.equal((await host.apps()).length, 2);
  assert.equal((await host.installed()).length, 3);
  const wechat = { id: 'com.tencent.xinWeChat', name: 'WeChat' };
  assert.deepEqual(await host.describe({ apps: ['com.tencent.xinWeChat', 'none'] }), [wechat]);
  assert.deepEqual(await host.describe({ paths: ['/Applications/WeChat.app', '/etc/hosts'] }), [wechat]);
  assert.deepEqual(await host.icons(['a'], 128), { a: 'a@128' });
  await host.open('com.tencent.xinWeChat');
  await assert.rejects(host.open('none'));
});

test('画面拆包后仍完整；确认、刷新与停止传给采集程序，停止后的画面不再上交', async t => {
  const host = await start(t);
  const first = recorder();
  const capture = host.capture({ window: 1, app: 'a' }, first.sink);
  assert.deepEqual(await first.next(), ['status', 'live']);
  const [, frame] = await first.next();
  assert.equal(frame.sequence, 1);
  assert.equal(frame.key, true);
  assert.equal(frame.data.length, 100_000);
  assert.deepEqual([frame.width, frame.height], [601, 401]);
  assert.ok(Math.abs(Date.now() - frame.capturedAt) < 5000);
  capture.ack(2);
  assert.deepEqual([...(await first.next())[1].data], [2]);
  capture.refresh();
  assert.deepEqual(await first.next(), ['status', 'offscreen']);
  capture.close();
  const second = recorder();
  host.capture({ window: 404, app: 'a' }, second.sink);
  assert.deepEqual(await second.next(), ['ended', 'closed']);
});

test('输入传给采集程序，丢弃的原因传回来；停止后的输入不再送出', async t => {
  const host = await start(t);
  assert.equal(await host.checkInput(), true);
  await host.requestInput();
  const record = recorder();
  const capture = host.capture({ window: 1, app: 'a' }, record.sink);
  assert.deepEqual(await record.next(), ['status', 'live']);
  await record.next();
  capture.input({ type: 'key', code: 12, down: true, modifiers: 8 });
  assert.deepEqual(JSON.parse((await record.next())[1].data), {
    cmd: 'input',
    type: 'key',
    code: 12,
    down: true,
    modifiers: 8
  });
  capture.close();
  capture.input({ type: 'release' });
  const next = recorder();
  host.capture({ window: 1, app: 'a' }, next.sink);
  assert.deepEqual(await next.next(), ['status', 'live']);
  assert.equal((await next.next())[1].sequence, 1);

  const viewOnly = await start(t, 'view');
  assert.equal(await viewOnly.check(), true);
  assert.equal(await viewOnly.checkInput(), false);
  const blocked = recorder();
  const refused = viewOnly.capture({ window: 1, app: 'a' }, blocked.sink);
  await blocked.next();
  await blocked.next();
  refused.input({ type: 'text', text: 'a' });
  assert.deepEqual(await blocked.next(), ['blocked', 'accessibility']);
});

test('可以同时采集几个窗口，画面和事件各归各的；停掉一个不影响另一个，程序退出时全部结束', async t => {
  const host = await start(t);
  const [first, second] = [recorder(), recorder()];
  const one = host.capture({ window: 1, app: 'a', control: true }, first.sink);
  const two = host.capture({ window: 2, app: 'a', control: true }, second.sink);
  for (const record of [first, second]) {
    assert.deepEqual(await record.next(), ['status', 'live']);
    assert.equal((await record.next())[1].sequence, 1);
  }
  two.arrange({ action: 'resize', width: 700, height: 500, asked: 3 });
  assert.deepEqual(await second.next(), ['window', { width: 700, height: 500, asked: 3 }]);
  one.arrange({ action: 'minimize' });
  assert.deepEqual(JSON.parse((await first.next())[1].data), { cmd: 'arrange', action: 'minimize' });
  one.close();
  two.ack(4);
  assert.deepEqual([...(await second.next())[1].data], [4]);
  await host.close();
  assert.deepEqual(await second.next(), ['ended', 'unavailable']);
});

test('先列应用、后给辅助功能授权时，换一个采集进程再操作', async t => {
  const { path, granted, starts } = await screenHelper(t, 'later');
  const host = screenHost(path);
  t.after(() => host.close());
  await host.apps();
  assert.equal(await host.checkInput(), false);
  await writeFile(granted, '');
  assert.equal(await host.check(), true);
  await host.windows(['a']);
  assert.equal(await starts(), 2);
  assert.equal(await host.checkInput(), true);
  await host.windows(['a']);
  assert.equal(await starts(), 3, '上一个进程启动时，还不知道已有这项授权');
  assert.equal(await host.checkInput(), true);
  await host.windows(['a']);
  assert.equal(await starts(), 3);
});

test('采集程序崩溃或回错长度时，画面以不可用结束，下一次请求重新启动', async t => {
  for (const mode of ['crash', 'broken']) {
    const host = await start(t, mode);
    const record = recorder();
    host.capture({ window: 1, app: 'a' }, record.sink);
    assert.deepEqual(await record.next(), ['ended', 'unavailable']);
    assert.equal((await host.apps()).length, 2);
  }
});

test('关闭后不再启动采集程序', async t => {
  const host = await start(t);
  await host.apps();
  await host.close();
  await assert.rejects(host.apps());
  const record = recorder();
  host.capture({ window: 1, app: 'a' }, record.sink);
  assert.deepEqual(await record.next(), ['ended', 'unavailable']);
});
