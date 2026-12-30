import { ask, current, field, focusButton, invoke, onAction, setText, showError, value, watch } from './bridge.js';

const logins = {
  console: '已检测到本机 Console 登录。',
  none: '未检测到本机登录。',
  unsupported: '已检测到 Claude Code 登录，但不是网关可用的 Console 档案。',
  unknown: '无法检测本机登录。'
};
/** 这一份界面带着 Claude 编码；默认构建换成 `coding-off.js`。 */
export const available = true;
let login;
let editing = false;
/** 由入口给出：准备 Claude Code，以及带着新设置重启服务。 */
let host;

const local = () => value('auth') === 'local';
const online = () => ['local', 'api'].includes(current().auth);

function credentials() {
  return local() ?
      { auth: 'local', apiKey: '', baseUrl: '' }
    : { auth: 'api', apiKey: value('key'), baseUrl: value('base') };
}

let checkVersion = 0;
let checking = false;

function cancelTest() {
  field('confirmation').hidden = true;
  field('test-action').hidden = false;
  field('cost').textContent = '';
}

function resetModels() {
  checkVersion++;
  cancelTest();
  field('models').replaceChildren();
  field('choices').hidden = true;
  field('catalog').textContent = field('test-result').textContent = '';
}

function showCheck(target, text, state = '') {
  target.className = state;
  target.textContent = text;
}

/** 正在设置时用表单里的凭据检查，否则用正在运行的；后者在服务里异步进行，不挡住换码和停止共享。 */
async function requestCheck(model, version) {
  const action = model ? 'test_model' : 'models';
  let result = await ask(action, { ...(model && { model }), ...(editing && credentials()) });
  while (result.pending && version === checkVersion) {
    await new Promise(resolve => setTimeout(resolve, 150));
    if (version !== checkVersion) return;
    result = await ask('model_result');
  }
  return result;
}

function showModels(models, duration) {
  if (!models.length) return showCheck(field('catalog'), `没有可用模型，请检查账户权限。（${duration}）`);
  const select = field('models');
  select.replaceChildren(...models.map(id => new Option(id, id)));
  select.selectedIndex = 0;
  field('choices').hidden = false;
  showCheck(field('catalog'), `已读取 ${models.length} 个模型 · ${duration}`, 'good');
}

async function check(model) {
  if (checking) return;
  if (editing && !local() && (!field('base').reportValidity() || !field('key').reportValidity())) return;
  if (!model) resetModels();
  const version = checkVersion;
  const started = performance.now();
  const target = field(model ? 'test-result' : 'catalog');
  checking = true;
  show();
  showCheck(target, model ? `正在测试 ${model}…` : '正在读取模型列表…');
  const result = await requestCheck(model, version);
  checking = false;
  show();
  if (version !== checkVersion) return;
  const duration = `${Math.round(performance.now() - started)} ms`;
  if (result.error) showCheck(target, `${result.error}（${duration}）`, 'bad');
  else if (result.tested) showCheck(target, `测试成功 · ${model} · ${duration}`, 'good');
  else showModels(result.models, duration);
  const trigger = model ? 'test-model' : 'list-models';
  const focused = document.activeElement;
  if (focused !== document.body && !field(trigger).contains(focused)) return;
  if (!model && !field('choices').hidden) field('models').focus();
  else focusButton(trigger);
}

onAction('list-models', () => check());
onAction('test-model', () => {
  field('test-result').textContent = '';
  field('cost').textContent = `将向 ${value('models')} 发送简短的测试消息，可能产生费用。不会发送项目或对话内容。`;
  field('test-action').hidden = true;
  field('confirmation').hidden = false;
  focusButton('cancel-test');
});
function dismissTest() {
  cancelTest();
  focusButton('test-model');
}
onAction('cancel-test', dismissTest);
field('confirmation').addEventListener('keydown', event => {
  if (event.key === 'Escape') dismissTest();
});
onAction('confirm-test', () => {
  dismissTest();
  return check(value('models'));
});
field('models').addEventListener('change', () => {
  cancelTest();
  field('test-result').textContent = '';
});
field('key').addEventListener('input', resetModels);

function clearKey() {
  resetModels();
  field('secret').value = '';
  field('secret').visible = false;
}

function setBase(base) {
  clearKey();
  field('provider').value = base;
}

function show() {
  const active = online();
  const { settings = {} } = current();
  field('coding-intro').hidden = active || editing;
  field('coding-active').hidden = !active || editing;
  field('coding-form').hidden = !editing;
  field('diagnostics').hidden = editing ? !login : !active;
  field('coding-state').classList.toggle('online', active);
  setText('coding-state', active ? '已启用' : '未启用');
  const auth = current().auth === 'local' ? '本机 Console 登录' : 'API Key';
  setText(
    'active-auth',
    active ?
      `认证：${auth}。${settings.projectsRoot ? `项目目录：${settings.projectsRoot}` : '没有授权项目目录。'}`
    : ''
  );
  if (!active && settings.auth === 'api')
    setText('active-auth', '上次使用的是 API Key。密钥不保存，重新输入后才能启用。');
  const available = login === 'console';
  const hint =
    !local() ? '请填写 API Key。'
    : available ? '将使用本机登录。'
    : '请登录 Console 后重新检测，或改用 API Key。';
  setText('login', login ? logins[login] + hint : '正在检测本机登录…');
  field('credentials').hidden = local();
  field('secret').disabled = field('base').disabled = local();
  field('detect').disabled = !login;
  field('coding-on').disabled = !login || (local() && !available);
  field('list-models').disabled = checking || (editing && field('coding-on').disabled);
  field('models').disabled = field('test-model').disabled = checking;
}
watch(show);

async function detect() {
  resetModels();
  login = undefined;
  show();
  const result = await ask('auth');
  login = Object.hasOwn(logins, result.login) ? result.login : 'unknown';
  show();
}

/** 打开设置表单：先备好 Claude Code，再检测本机登录，有就默认用它。 */
async function edit(auth) {
  if (!(await host.prepare(true))) return;
  const { settings } = current();
  editing = true;
  if (!field('directory').value) field('directory').value = settings.projectsRoot;
  show();
  await detect();
  field('auth').value = auth ?? (login === 'console' ? 'local' : 'api');
  if (!local()) setBase(field('suggestion').textContent || settings.baseUrl || field('base').defaultValue);
  show();
  if (!local()) field('key').focus();
  else focusButton('coding-on');
}

function close() {
  editing = false;
  clearKey();
  show();
  focusButton(online() ? 'coding-edit' : 'coding-setup');
}

field('auth').addEventListener('valuechange', () => {
  resetModels();
  showError();
  queueMicrotask(show);
});
field('provider').addEventListener('valuechange', clearKey);
onAction('reset', () => {
  setBase(field('base').defaultValue);
  field('key').focus();
});
onAction('coding-setup', () => edit());
onAction('coding-edit', () => edit(current().auth));
onAction('coding-cancel', close);
onAction('detect', detect);
onAction('choose', async () => {
  const path = await invoke('choose_projects');
  if (path) field('directory').value = path;
});
field('coding-form').onsubmit = async event => {
  event.preventDefault();
  if (field('coding-on').disabled) return;
  field('coding-on').disabled = true;
  const started = await host.restart({ ...credentials(), projectsRoot: value('projects') });
  if (started) return close();
  show();
};
onAction('coding-off', async () => {
  await host.restart({ auth: 'off', coding: false });
  focusButton('coding-setup');
});

/** 外部链接提议的地址要本人核对；接受后切到 API Key，密钥重新输入。 */
export async function readOffer() {
  const base = await ask('provider');
  if (typeof base !== 'string') return;
  field('suggestion').textContent = base;
  field('offer').hidden = false;
  field('pages').value = 'coding';
}
onAction('accept', async () => {
  field('offer').hidden = true;
  await edit('api');
  field('suggestion').textContent = '';
});
onAction('dismiss', () => {
  field('offer').hidden = true;
  field('suggestion').textContent = '';
  if (!editing) focusButton(online() ? 'coding-edit' : 'coding-setup');
  else field('auth').api.focus();
});

export function connect(functions) {
  host = functions;
}
