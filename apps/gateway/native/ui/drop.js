import { current, field, listen, setText, showNotice } from './bridge.js';
import { addFolders } from './folders.js';
import { t } from './text.js';
import { addApps } from './windows.js';

/** 从访达拖进来的：应用加到「远程窗口」，其余当成文件夹，加到「远程文件夹」。 */
const isApp = path => /\.app\/?$/iu.test(path);
const overlay = field('drop');

void listen('tauri://drag-enter', ({ payload: { paths = [] } }) => {
  overlay.hidden = !paths.length;
  setText(
    'drop-text',
    paths.every(isApp) ? t('松开即可添加应用')
    : paths.some(isApp) ? t('松开即可添加')
    : t('松开即可共享文件夹')
  );
});
void listen('tauri://drag-leave', () => (overlay.hidden = true));
void listen('tauri://drag-drop', async ({ payload: { paths = [] } }) => {
  overlay.hidden = true;
  if (!paths.length || !current().settings) return;
  for (const dialog of ['picker', 'renaming', 'allowing']) field(dialog).open = false;
  const apps = paths.filter(isApp);
  const folders = paths.filter(path => !isApp(path));
  field('pages').value = folders.length ? 'folders' : 'windows';
  const said = apps.length ? await addApps({ paths: apps }) : '';
  showNotice(said + (folders.length ? await addFolders(folders) : ''));
});
