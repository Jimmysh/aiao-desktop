const { core, event } = window.__TAURI__;
export const { invoke } = core;
export const listen = (name, run) => event.listen(name, run, { target: 'main' });

export const field = id => document.getElementById(id);
export const value = id => field(id).value.trim();
export const focusButton = id => field(id).querySelector('button').focus();
/** 点按钮；返回的任务完成前，按钮保持忙碌。 */
export const onAction = (id, run) =>
  field(id).addEventListener('action', action => {
    const task = run();
    if (task) action.detail.waitUntil(task);
  });
/** 内容没变就不写：同一句话不让读屏反复念。 */
export function setText(id, text) {
  if (field(id).textContent !== text) field(id).textContent = text;
}

export function showError(message = '', retry = false) {
  field('problem').hidden = !message;
  field('retry').hidden = !retry;
  setText('error', message);
}

export function showNotice(message = '') {
  setText('notice', message);
}

/** 问一次服务；拒绝和没有回应都变成 `error`。 */
export async function ask(action, options) {
  try {
    return (await invoke('gateway', { request: { action, ...options } })) ?? {};
  } catch (error) {
    return { error: String(error) };
  }
}

const watchers = [];
let state = {};
let changes = 0;
let poll;

/** 服务状态和设置，都以服务最近一次的回答为准。 */
export const current = () => state;
export const watch = run => watchers.push(run);

function update(next) {
  state = next;
  for (const run of watchers) run(next);
  clearTimeout(poll);
  if (next.endpoint) poll = setTimeout(refresh, 1000);
}

/** 服务停了，状态里就没有设置；另外读一次，界面照样能看和改。 */
export async function refresh() {
  const asked = changes;
  const status = await ask('status');
  if (asked !== changes) return;
  if (status.error) showError(status.error);
  const next = status.settings ? status : await ask('settings');
  if (asked === changes && next.settings) update(next);
}

/** 改变状态的操作：成功后立即刷新界面，失败时说明原因；`quiet` 时原因留给调用方说。 */
export async function change(action, options, quiet = false) {
  changes += 1;
  showError();
  showNotice();
  const result = await ask(action, options);
  changes += 1;
  if (result.settings) update(result);
  else void refresh();
  if (result.error && !quiet) showError(result.error);
  return result;
}
