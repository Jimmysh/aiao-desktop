import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { fixture } from './artifact.mjs';
import { sidecar } from './sidecar.mjs';
import { modelFixture, textReply } from './support/model-fixture.mjs';
import { screenHelper } from './support/screen-helper.mjs';

const settings = {
  action: 'start',
  auth: 'api',
  origin: 'https://desktop.aiao.io',
  port: 0,
  apiKey: 'fixture-secret',
  baseUrl: '',
  projectsRoot: ''
};

const [TextEdit, WeChat] = [
  { id: 'com.apple.TextEdit', name: 'TextEdit' },
  { id: 'com.tencent.xinWeChat', name: 'WeChat' }
];
const FIXED = /^(?:[2-9A-HJKMNP-Z]{4}-){3}[2-9A-HJKMNP-Z]{4}$/u;

async function setup(t) {
  const { env, cli } = await fixture(t);
  return sidecar(t, join(cli, '../native.mjs'), env);
}

/** 带替身采集程序的 Mica 服务；`launch` 再调用一次就是退出后重新打开。 */
async function mica(t) {
  const { env, cli, state } = await fixture(t);
  const launch = async mode => {
    const { path } = await screenHelper(t, mode);
    return sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SCREEN_PATH: path });
  };
  const request = ({ endpoint }, path, token, origin = settings.origin) =>
    fetch(endpoint + path, {
      method: path === '/pair' ? 'POST' : 'GET',
      headers: { origin, Authorization: `Bearer ${token}` }
    });
  return { launch, request, file: join(state, 'mica.json') };
}

test('启动前只读模型目录；确认后仅测试目录中的模型，不回传回复或供应商错误正文', { timeout: 20000 }, async t => {
  let status = 401;
  const { env, requests } = await modelFixture(t, textReply, {
    prefix: '/anthropic',
    listModels(req, res) {
      assert.equal(req.headers['x-api-key'], settings.apiKey);
      if (status !== 200) return res.writeHead(status).end('fixture-secret');
      res.end(JSON.stringify({ data: [{ id: 'first' }, { id: 'vendor/second' }, { id: '../invalid' }] }));
    }
  });
  const { send, close } = await setup(t);
  const list = { action: 'models', auth: 'api', apiKey: settings.apiKey, baseUrl: env.ANTHROPIC_BASE_URL };
  assert.ok((await send({ ...list, baseUrl: 'http://example.org' })).error);
  assert.ok((await send({ ...list, apiKey: '' })).error);
  assert.match((await send(list)).error, /HTTP 401/u);
  status = 200;
  assert.deepEqual(await send(list), { models: ['first', 'vendor/second'] });
  const testModel = { ...list, action: 'test_model', model: 'vendor/second' };
  assert.ok((await send({ ...testModel, model: 'other' })).error);
  assert.ok((await send({ ...testModel, model: null })).error);
  assert.equal(requests.length, 0);
  assert.deepEqual(await send(testModel), { tested: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'vendor/second');
  assert.ok(!requests[0].tools?.length);
  assert.ok((await send({ action: 'model_result' })).error);
  await close();
});

test('运行中用已启动的凭据异步检查，不阻塞换配对码，也不接受替换地址', { timeout: 10000 }, async t => {
  const waiting = Promise.withResolvers();
  const { env, requests } = await modelFixture(t, textReply, {
    listModels(req, res) {
      assert.equal(req.headers['x-api-key'], settings.apiKey);
      waiting.resolve(res);
    }
  });
  const { send, close } = await setup(t);
  const { endpoint, code } = await send({ ...settings, baseUrl: env.ANTHROPIC_BASE_URL });
  assert.ok((await send({ action: 'models', baseUrl: 'https://elsewhere.example' })).error);
  assert.deepEqual(await send({ action: 'models' }), { pending: true });
  const response = await waiting.promise;
  assert.ok((await send({ action: 'models' })).error);
  assert.deepEqual(await send({ action: 'model_result' }), { pending: true });
  assert.notEqual((await send({ action: 'replace_code' })).code, code);
  response.end(JSON.stringify({ data: [{ id: 'test' }] }));
  let result;
  do {
    await delay(10);
    result = await send({ action: 'model_result' });
  } while (result.pending);
  assert.deepEqual(result, { models: ['test'] });
  assert.equal((await send({ action: 'status' })).endpoint, endpoint);
  assert.equal(requests.length, 0);
  await close();
});

test('配对码长期有效：可以反复配对，重新打开也不变；本人换码后旧码和旧连接立即失效', { timeout: 15000 }, async t => {
  const { launch, request, file } = await mica(t);
  const first = await launch();
  const { code, settings: saved, endpoint: none } = await first.send({ action: 'status' });
  assert.match(code, FIXED);
  assert.equal(none, undefined);
  assert.deepEqual(saved, {
    origin: 'https://desktop.aiao.io',
    port: 4414,
    projectsRoot: '',
    auth: 'off',
    baseUrl: '',
    apps: [],
    hours: 4,
    control: false
  });
  const started = await first.send({ action: 'start', port: 0 });
  assert.match(started.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/u);
  assert.equal(started.code, code);
  assert.equal(started.pairedOrigin, null);
  assert.equal(started.auth, 'off');
  assert.equal((await request(started, '/api/status', code)).status, 404);
  assert.equal((await request(started, '/pair', code, 'https://elsewhere.example')).status, 403);
  const pair = async (service, value = code) => {
    const response = await request(service, '/pair', value);
    return response.ok ? (await response.json()).token : response.status;
  };
  assert.equal((await pair(started)).length, 43);
  assert.equal((await pair(started)).length, 43);
  assert.equal((await first.send({ action: 'status' })).pairedOrigin, settings.origin);
  await first.close();

  const { send, close } = await launch();
  const again = await send({ action: 'start', port: 0 });
  assert.equal(again.code, code);
  const token = await pair(again);
  assert.equal((await request(again, '/session', token)).status, 200);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).code, code);

  assert.match((await send({ action: 'replace_code', code: 'too-short' })).error, /16 到 64 位/u);
  assert.equal((await request(again, '/session', token)).status, 200, '不合格的新码不影响现在的连接');
  const mine = 'my-own-code_2026';
  assert.equal((await send({ action: 'replace_code', code: mine })).code, mine);
  assert.equal((await request(again, '/session', token)).status, 401);
  assert.equal(await pair(again), 401);
  assert.equal((await pair(again, mine)).length, 43);
  const { code: random } = await send({ action: 'replace_code' });
  assert.match(random, FIXED);
  assert.notEqual(random, code);
  await close();
  await assert.rejects(request(again, '/session', token));
});

test('设置坏了一项只影响那一项；API Key 不落盘；写不下来时说明', { timeout: 15000 }, async t => {
  const { launch, file } = await mica(t);
  const code = 'fixture-stored-code';
  await writeFile(
    file,
    JSON.stringify({
      code,
      origin: 'http://localhost:4410',
      port: 80,
      projectsRoot: 'relative',
      auth: 'other',
      apps: [TextEdit, { id: 1 }, null, TextEdit],
      hours: 3,
      control: true
    })
  );
  const first = await launch();
  const status = await first.send({ action: 'status' });
  assert.equal(status.code, code);
  assert.deepEqual(status.settings, {
    origin: 'http://localhost:4410',
    port: 4414,
    projectsRoot: '',
    auth: 'off',
    baseUrl: '',
    apps: [TextEdit],
    hours: 4,
    control: true
  });
  const { auth, settings: started } = await first.send({ ...settings, baseUrl: 'http://localhost:3000' });
  assert.equal(auth, 'api');
  assert.equal(started.auth, 'api');
  assert.equal(started.baseUrl, 'http://localhost:3000');
  assert.doesNotMatch(await readFile(file, 'utf8'), /fixture-secret/u);
  await first.close();

  /* 上次用的是 API Key，它没有存；先只开其余服务，记住的选择不变。 */
  const second = await launch();
  const resumed = await second.send({ action: 'start', port: 0, coding: false });
  assert.equal(resumed.auth, 'off');
  assert.equal(resumed.settings.auth, 'api');
  assert.equal(resumed.settings.origin, settings.origin);
  await second.close();

  await writeFile(file, 'not json');
  const third = await launch();
  assert.match((await third.send({ action: 'status' })).code, FIXED);
  await third.close();

  await chmod(file, 0);
  const locked = await launch();
  const unreadable = await locked.send({ action: 'status' });
  assert.equal(unreadable.unsaved, true);
  await locked.close();
  await chmod(file, 0o600);
  assert.notEqual(JSON.parse(await readFile(file, 'utf8')).code, unreadable.code, '读不了的文件不能被盖掉');
});

test(
  '应用名单：能从应用列表或访达添加，不能共享的不加；开启期间增减当场生效，下次打开还在',
  { timeout: 15000 },
  async t => {
    const { launch } = await mica(t);
    const first = await launch();
    assert.deepEqual((await first.send({ action: 'app_choices' })).choices, [
      { ...TextEdit, running: true },
      { ...WeChat, running: false }
    ]);
    assert.deepEqual((await first.send({ action: 'app_icons', ids: [WeChat.id, 'com.apple.Terminal'] })).icons, {
      [WeChat.id]: `${WeChat.id}@64`
    });
    const dropped = await first.send({
      action: 'app_add',
      paths: ['/Applications/WeChat.app', '/Applications/Terminal.app', '/etc/hosts']
    });
    assert.deepEqual([dropped.added, dropped.ignored], [['WeChat'], 2]);
    assert.deepEqual(dropped.settings.apps, [WeChat]);
    assert.deepEqual((await first.send({ action: 'app_add', ids: [WeChat.id] })).added, []);
    assert.match((await first.send({ action: 'screen_on', hours: 1, control: true })).error, /先启动服务/u);
    await first.close();

    const { send, close } = await launch();
    const started = await send({ action: 'start', port: 0 });
    assert.deepEqual(started.settings.apps, [WeChat]);
    assert.equal(started.screen.enabled, false, '记住的只是选择，重新打开后仍要本人开启');
    const on = await send({ action: 'screen_on', hours: 1, control: true });
    assert.equal(on.screen.mode, 'control');
    assert.equal(on.settings.hours, 1);
    const added = await send({ action: 'app_add', ids: [TextEdit.id] });
    assert.deepEqual(added.settings.apps, [WeChat, TextEdit]);
    assert.equal(added.screen.expiresAt, on.screen.expiresAt);
    const longer = await send({ action: 'screen_on', hours: 8, control: true });
    assert.ok(longer.screen.expiresAt > on.screen.expiresAt + 6 * 3_600_000);
    assert.equal((await send({ action: 'app_remove', id: WeChat.id })).screen.enabled, true);
    const emptied = await send({ action: 'app_remove', id: TextEdit.id });
    assert.deepEqual(emptied.settings.apps, []);
    assert.deepEqual(emptied.screen, { enabled: false, reason: 'stopped', viewer: null });
    assert.match((await send({ action: 'screen_on', hours: 1, control: true })).error, /重新添加应用/u);
    await close();
  }
);

test('本机启动拒绝不安全的来源、模型地址、空凭据、非法端口和目录，不回显输入', { timeout: 15000 }, async t => {
  const { send, close } = await setup(t);
  for (const change of [
    { origin: 'http://elsewhere.example' },
    { origin: 'https://desktop.aiao.io/path' },
    { baseUrl: 'http://elsewhere.example' },
    { apiKey: ' ' },
    { auth: 'unknown' },
    { auth: 'local' },
    { port: 70000 },
    { projectsRoot: 'relative' },
    { projectsRoot: '/nonexistent/fixture-secret' },
    { action: 'other' }
  ])
    assert.ok((await send({ ...settings, ...change })).error);
  assert.ok((await send({ ...settings, origin: 'http://127.0.0.1:4411', baseUrl: 'http://localhost:3000' })).code);
  assert.ok((await send(settings)).error);
  await close();
});

test('认证探测只返回分类；本机模式启动前复查 Console，不接受自定义地址或订阅登录', { timeout: 15000 }, async t => {
  const { env, cli } = await fixture(t);
  const bin = join(env.HOME, 'runtime');
  await mkdir(bin, { recursive: true });
  const probe = (profile, regular = profile) =>
    writeFile(
      join(bin, 'claude'),
      `#!/bin/sh
if [ -n "$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN$ANTHROPIC_BASE_URL" ]; then exit 2; fi
if [ -n "$CLAUDE_CONFIG_DIR" ]; then
  [ "$ANTHROPIC_CONFIG_DIR" = "${env.HOME}/.config/anthropic" ] && [ "$HOME" != "${env.HOME}" ] || exit 2
  method=${profile}
else
  method=${regular}
fi
if [ "$method" = invalid ]; then echo fixture-secret; exit 1; fi
if [ "$method" = none ]; then echo '{"loggedIn":false}'; exit 1; fi
echo '{"loggedIn":true,"authMethod":"'"$method"'","apiProvider":"firstParty","email":"fixture-secret"}'
`,
      { mode: 0o755 }
    );
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), {
    ...env,
    MICA_CLAUDE_PATH: join(bin, 'claude'),
    ANTHROPIC_API_KEY: 'fixture-secret'
  });
  const detect = () => send({ action: 'auth' });
  const local = { ...settings, auth: 'local', apiKey: '' };
  assert.deepEqual(await detect(), { login: 'unknown' });
  await probe('invalid');
  assert.deepEqual(await detect(), { login: 'unknown' });
  await probe('none');
  assert.deepEqual(await detect(), { login: 'none' });
  await probe('none', 'claude.ai');
  assert.deepEqual(await detect(), { login: 'unsupported' });
  await probe('oauth_token');
  assert.deepEqual(await detect(), { login: 'console' });
  assert.ok((await send({ ...local, baseUrl: 'https://other.example' })).error);
  await probe('none');
  assert.ok((await send(local)).error);
  await probe('oauth_token');
  const result = await send(local);
  assert.equal(result.auth, 'local');
  assert.ok(result.code);
  await close();
});

test('远程窗口只能经父子管道开启；缺授权时说明，关闭和换码即时生效', { timeout: 15000 }, async t => {
  const { launch } = await mica(t);
  const denied = await launch('denied');
  const off = { enabled: false, reason: 'off', viewer: null };
  assert.deepEqual((await denied.send(settings)).screen, off);
  await denied.send({ action: 'app_add', ids: [TextEdit.id] });
  assert.equal((await denied.send({ action: 'screen_check' })).permitted, false);
  assert.match((await denied.send({ action: 'screen_on', hours: 1, control: false })).error, /屏幕录制/u);
  assert.deepEqual(await denied.send({ action: 'screen_permission' }), {});
  assert.deepEqual((await denied.send({ action: 'status' })).screen, off);
  await denied.close();

  const { send, close } = await launch();
  await send(settings);
  assert.deepEqual(await send({ action: 'screen_check' }), { permitted: true, controllable: true });
  assert.ok((await send({ action: 'screen_on', hours: 3, control: false })).error);
  assert.ok((await send({ action: 'screen_on', hours: 1, control: 'yes' })).error);
  const { screen } = await send({ action: 'screen_on', hours: 8, control: false });
  assert.equal(screen.mode, 'view');
  assert.ok(Math.abs(screen.expiresAt - Date.now() - 8 * 3_600_000) < 5000);
  const stopped = { enabled: false, reason: 'stopped', viewer: null };
  assert.deepEqual((await send({ action: 'screen_off' })).screen, stopped);
  await send({ action: 'screen_on', hours: 1, control: false });
  assert.deepEqual((await send({ action: 'replace_code' })).screen, stopped);
  await close();
});

test('可操作要有辅助功能授权；缺授权时说明，不悄悄降成只看', { timeout: 15000 }, async t => {
  const { launch } = await mica(t);
  const { send, close } = await launch('view');
  await send(settings);
  await send({ action: 'app_add', ids: [TextEdit.id] });
  assert.deepEqual(await send({ action: 'screen_check' }), { permitted: true, controllable: false });
  assert.match((await send({ action: 'screen_on', hours: 1, control: true })).error, /辅助功能/u);
  assert.equal((await send({ action: 'status' })).screen.enabled, false);
  assert.deepEqual(await send({ action: 'screen_permission', input: true }), {});
  assert.equal((await send({ action: 'screen_on', hours: 1, control: false })).screen.mode, 'view');
  await close();
});

test('先看过应用清单、后给授权时，不用重启 Mica 就能开启并列出窗口', { timeout: 15000 }, async t => {
  const { env, cli } = await fixture(t);
  const { path, granted } = await screenHelper(t, 'later');
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SCREEN_PATH: path });
  const { endpoint, code } = await send(settings);
  const { origin } = settings;
  assert.equal((await send({ action: 'app_add', ids: [TextEdit.id] })).settings.apps.length, 1);
  assert.equal((await send({ action: 'screen_check' })).permitted, false);
  const request = { action: 'screen_on', hours: 1, control: false };
  assert.match((await send(request)).error, /屏幕录制/u);
  await writeFile(granted, '');
  assert.equal((await send(request)).screen.enabled, true);
  const { token } = await (
    await fetch(`${endpoint}/pair`, { method: 'POST', headers: { origin, Authorization: `Bearer ${code}` } })
  ).json();
  const socket = new WebSocket(`${endpoint.replace(/^http/u, 'ws')}/chat`, { origin });
  t.after(() => socket.terminate());
  await once(socket, 'open');
  socket.send(JSON.stringify({ kind: 'auth', token }));
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).kind, 'ready');
  socket.send(JSON.stringify({ kind: 'screen_windows', requestId: 'a' }));
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).windows?.length, 1);
  await close();
});
