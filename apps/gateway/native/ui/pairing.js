import { change, current, field, onAction, setText, showNotice, value, watch } from './bridge.js';

watch(({ code, endpoint, pairedOrigin, settings }) => {
  setText('code', code);
  setText(
    'paired',
    pairedOrigin || (endpoint ? '现在没有桌面连接。配对过的桌面打开后会自动连接。' : '服务没有启动，桌面连接不上。')
  );
  setText('address', endpoint || `http://127.0.0.1:${settings.port}`);
  setText('active-origin', settings.origin || '不限，只凭配对码');
});

onAction('copy', async () => {
  try {
    await navigator.clipboard.writeText(current().code);
    showNotice('已复制配对码。');
  } catch {
    getSelection().selectAllChildren(field('code'));
    showNotice('已选中配对码，请按 ⌘C 复制。');
  }
});
onAction('edit-origin', () => {
  field('pages').value = 'settings';
  requestAnimationFrame(() => field('origin').focus());
});
onAction('replace', () => {
  field('custom').value = '';
  setText('custom-error', '');
  field('replacing').open = true;
});
field('custom').addEventListener('input', () => setText('custom-error', ''));
field('replace-form').onsubmit = async event => {
  event.preventDefault();
  if (field('replace-now').disabled) return;
  field('replace-now').disabled = true;
  const result = await change('replace_code', value('custom') ? { code: value('custom') } : {});
  field('replace-now').disabled = false;
  if (result.error) return setText('custom-error', result.error);
  field('replacing').open = false;
  showNotice('已更换配对码。请在桌面用新码重新配对一次。');
};
