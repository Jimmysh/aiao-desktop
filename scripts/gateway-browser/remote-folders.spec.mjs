import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { cp, mkdir, readFile, readdir, rename, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { expect } from 'playwright/test';
import { inspectFolder } from '../../apps/gateway/src/core/shared-folders.mjs';
import { createShared } from '../../apps/gateway/src/core/shared.mjs';
import { loopbackCertificate } from '../../apps/gateway/test/support/loopback-certificate.mjs';
import { COMPUTER, desktopFixture } from './remote-folders-support.mjs';

const present = path =>
  readFile(path).then(
    () => true,
    () => false
  );

/** 让网关慢慢收上传的内容。本机不到一秒就传完 200 MB，来不及在中途断开。 */
function slowUpload({ request }) {
  if (request.method !== 'PUT') return;
  const read = request.iterator;
  request.iterator = async function* (options) {
    for await (const chunk of read.call(request, options)) {
      yield chunk;
      await wait(5);
    }
  };
}

test('在「网络」里连上电脑，打开共享文件夹，浏览、编辑、整理和删除都作用在那台电脑上', async t => {
  const fixture = await desktopFixture(t);
  const { page, helpers, finder, site, item, bar, menu, names, errors } = fixture;

  await item(COMPUTER).dblclick();
  await expect(bar).toHaveText(`Not connected to ${COMPUTER}. Enter the pairing code shown in Mica.`);
  await finder.locator('[data-remote-code]').fill('wrong-code');
  await finder.locator('[data-remote-connect]').click();
  await expect(finder.getByRole('status')).toContainText(['The pairing code is wrong, or it was changed in Mica.']);
  await fixture.pair();
  await expect(bar).toHaveText(`Connected to ${COMPUTER}`);
  assert.deepEqual(await names(), ['Archive', 'Site']);

  await item('Site').dblclick();
  await expect(item('notes.txt')).toBeVisible();
  assert.deepEqual(await names(), ['src', 'credentials.json', 'notes.txt']);
  await expect(item('credentials.json')).toHaveAttribute('aria-label', /can’t be read/);
  const { violations } = await new AxeBuilder({ page }).include('.win[data-app="finder"]').analyze();
  assert.deepEqual(
    violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)]),
    []
  );

  /* 编辑：保存写到那台电脑；别处改了，这里跟着变。 */
  await item('notes.txt').dblclick();
  const editor = helpers.win('textedit');
  const text = editor.getByRole('textbox').first();
  await expect(text).toHaveText('first line');
  await text.press('ControlOrMeta+a');
  await page.keyboard.type('saved from the desktop');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => readFile(join(site, 'notes.txt'), 'utf8')).toBe('saved from the desktop');
  await expect(editor.getByRole('status').first()).toHaveText('Saved');
  await writeFile(join(site, 'notes.txt'), 'changed over there');
  await expect(text).toHaveText('changed over there');
  await editor.locator('.tl .c').click();

  /* 新建、改名、远程新增、删除。 */
  await finder.locator('[data-body]').click({ button: 'right', position: { x: 500, y: 330 } });
  await menu('New Folder').click();
  await page.locator('[data-rename-input]').fill('drafts');
  await page.keyboard.press('Enter');
  await expect(item('drafts')).toBeVisible();
  await writeFile(join(site, 'drafts', 'a.txt'), 'a');
  await writeFile(join(site, 'later.txt'), 'later');
  await expect(item('later.txt')).toBeVisible();
  await item('drafts').click({ button: 'right' });
  await menu('Delete…').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(`This is deleted from ${COMPUTER} right away.`);
  await expect(dialog).toContainText('Items in total: 2, 1 byte.');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(item('drafts')).toHaveCount(0);
  assert.deepEqual((await readdir(site)).sort(), ['.env', 'credentials.json', 'later.txt', 'notes.txt', 'src']);

  /* 分栏视图逐级展开；搜索在远程电脑上做。 */
  await finder.locator('[data-view="column"]').click();
  await item('src').click();
  await item('deep').click();
  await expect(item('leaf.txt')).toBeVisible();
  await finder.locator('[data-q]').fill('leaf');
  await finder.locator('[data-view="icon"]').click();
  await expect(item('leaf.txt')).toBeVisible();
  await finder.locator('[data-q]').fill('');

  /* 只读的共享不能改。 */
  await finder.locator('[data-path] [data-i="0"]').click();
  await item('Archive').dblclick();
  await expect(bar).toHaveText(`Connected to ${COMPUTER} · Read-only`);
  await item('old.txt').click({ button: 'right' });
  await expect(menu('Rename')).toHaveAttribute('aria-disabled', 'true');
  await expect(menu('Delete…')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  await finder.locator('[data-remote-eject]').click();
  await expect(finder.locator('[data-place="Volumes/Archive"]')).toHaveCount(0);
  await expect(finder.locator('[data-place="Volumes/Site"]')).toBeVisible();
  assert.deepEqual(errors, []);
});

test('桌面和网关都走 HTTPS 时一样能用：打开、保存，断线后补齐', async t => {
  const certificate = await loopbackCertificate(t);
  const fixture = await desktopFixture(t, { certificate });
  const { page, helpers, gateway, site, item, bar, openShare, errors } = fixture;
  assert.match(gateway.url, /^https:/u);
  await openShare('Site');
  await item('notes.txt').dblclick();
  const editor = helpers.win('textedit');
  const text = editor.getByRole('textbox').first();
  await expect(text).toHaveText('first line');
  await text.press('ControlOrMeta+a');
  await page.keyboard.type('saved over https');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => readFile(join(site, 'notes.txt'), 'utf8')).toBe('saved over https');
  await expect(editor.getByRole('status').first()).toHaveText('Saved');
  fixture.cut();
  await expect(bar).not.toHaveText(`Connected to ${COMPUTER}`);
  await writeFile(join(site, 'later.txt'), 'later');
  fixture.mend();
  await expect(item('later.txt')).toBeVisible({ timeout: 15_000 });
  await expect(text).toHaveText('saved over https');
  assert.deepEqual(errors, []);
});

test('断线时继续编辑，重连后上传；两边都改过时由用户选择', async t => {
  const fixture = await desktopFixture(t);
  const { page, helpers, site, item, bar, errors } = fixture;
  await fixture.openShare('Site');
  await item('notes.txt').dblclick();
  const editor = helpers.win('textedit');
  const text = editor.getByRole('textbox').first();
  const status = editor.getByRole('status').first();
  await expect(text).toHaveText('first line');
  const write = async value => {
    await text.press('ControlOrMeta+a');
    await page.keyboard.type(value);
    await page.keyboard.press('ControlOrMeta+s');
  };

  fixture.cut();
  await expect(bar).toContainText(`Lost the connection to ${COMPUTER}. Trying again…`);
  await write('written offline');
  await expect(status).toHaveText('Waiting to upload');
  await write('written offline again');
  await expect(status).toHaveText('Waiting to upload');
  await expect(bar).toContainText('1 waiting to upload');
  await expect(item('notes.txt')).toHaveAttribute('aria-label', /waiting to upload/);
  assert.equal(await readFile(join(site, 'notes.txt'), 'utf8'), 'first line');

  /* 断线时不能改名和删除；推出和删除登记之前提醒还有没上传的。 */
  const { finder, menu } = fixture;
  await finder.locator('[data-place="Volumes/Site"]').click();
  await item('src').click({ button: 'right' });
  await menu('Rename').click();
  await page.locator('[data-rename-input]').fill('renamed');
  await page.keyboard.press('Enter');
  await expect(fixture.toast).toContainText('Not connected');
  await page.keyboard.press('Escape');
  await expect(item('src')).toBeVisible();
  await finder.locator('[data-remote-eject]').click();
  const eject = finder.getByRole('alertdialog');
  await expect(eject).toContainText('haven’t been uploaded');
  await eject.getByRole('button', { name: 'Cancel' }).click();
  await helpers.launch('Settings');
  await helpers.win('settings').locator('[data-sec="remote-targets"]').click();
  const targets = helpers.win('settings').getByRole('region', { name: 'Remote targets' });
  await targets.getByRole('button', { name: `Delete ${COMPUTER}` }).click();
  await expect(targets.locator('[data-delete-unsent]')).toContainText('not uploaded yet: 1.');
  await targets.getByRole('button', { name: 'Cancel', exact: true }).click();
  await helpers.win('settings').locator('.tl .c').click();
  await page.locator('#dock .di[data-app="textedit"]').click();
  fixture.mend();
  await expect(status).toHaveText('Saved', { timeout: 40_000 });
  assert.equal(await readFile(join(site, 'notes.txt'), 'utf8'), 'written offline again');
  await expect(bar).toHaveText(`Connected to ${COMPUTER}`);

  fixture.cut();
  await expect(bar).toContainText('Trying again…');
  await write('mine');
  await expect(status).toHaveText('Waiting to upload');
  await writeFile(join(site, 'notes.txt'), 'theirs');
  fixture.mend();
  await expect(bar).toContainText('1 with conflicts', { timeout: 40_000 });
  assert.equal(await readFile(join(site, 'notes.txt'), 'utf8'), 'theirs');
  await expect(text).toHaveText('mine');
  const dialog = editor.getByRole('alertdialog');
  await expect(dialog).toContainText('Which version do you want to keep?');
  await dialog.getByRole('button', { name: 'Replace with Mine' }).click();
  await expect(status).toHaveText('Saved');
  assert.equal(await readFile(join(site, 'notes.txt'), 'utf8'), 'mine');
  await expect(bar).toHaveText(`Connected to ${COMPUTER}`);
  assert.deepEqual(errors, []);
});

test('和本地磁盘互相复制；刷新后远程文件夹还在，断线也能看上次的内容', async t => {
  const fixture = await desktopFixture(t);
  const { page, finder, site, item, bar, errors, helpers } = fixture;
  await fixture.openShare('Site');
  const copyTo = async (name, place) => {
    await item(name).click();
    await page.keyboard.press('ControlOrMeta+c');
    await finder.locator(`[data-place="${place}"]`).click();
    await finder.locator('[data-body]').click({ position: { x: 560, y: 380 } });
    await page.keyboard.press('ControlOrMeta+v');
  };
  await copyTo('src', 'Documents');
  await item('src').dblclick();
  await item('deep').dblclick();
  await expect(item('leaf.txt')).toBeVisible();
  await copyTo('leaf.txt', 'Volumes/Site');
  await expect(item('leaf.txt')).toBeVisible();
  assert.equal(await readFile(join(site, 'leaf.txt'), 'utf8'), 'leaf');
  const big = Buffer.alloc(3 * 1024 * 1024, 7);
  await finder.locator('input[type="file"]').setInputFiles({ name: 'big.bin', mimeType: 'x/y', buffer: big });
  await expect(item('big.bin')).toBeVisible();
  assert.deepEqual(await readFile(join(site, 'big.bin')), big);
  assert.equal(await present(join(site, 'src', 'main.ts')), true);

  await page.reload();
  await helpers.restored();
  await expect(bar).toContainText(
    `Not connected to ${COMPUTER}. Enter the pairing code shown in Mica. Showing files as of`
  );
  await expect(item('leaf.txt')).toBeVisible();
  await fixture.pair();
  await expect(bar).toHaveText(`Connected to ${COMPUTER}`);
  assert.deepEqual(errors, []);
});

test('只用键盘连接、打开、删除和推出，焦点一直在 Finder 里', async t => {
  const fixture = await desktopFixture(t);
  const { page, finder, gateway, item, bar, site, errors } = fixture;
  const { keyboard } = page;
  await finder.locator('[data-place="Network"]').press('Enter');
  await item(COMPUTER).press('Enter');
  const code = finder.locator('[data-remote-code]');
  await expect(code).toBeFocused();
  await keyboard.type(gateway.issue());
  await keyboard.press('Enter');
  await expect(bar).toHaveText(`Connected to ${COMPUTER}`);
  await expect(item('Archive')).toBeFocused();
  await keyboard.press('ArrowRight');
  await expect(item('Site')).toBeFocused();
  await keyboard.press('Enter');
  await expect(item('src')).toBeFocused();
  await keyboard.press('ControlOrMeta+ArrowDown');
  await expect(item('deep')).toBeFocused();
  await keyboard.press('Backspace');
  await expect(item('src')).toBeFocused();
  await keyboard.press('ControlOrMeta+Backspace');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await keyboard.press('Escape');
  await expect(item('src')).toBeFocused();
  await keyboard.press('ControlOrMeta+Backspace');
  await dialog.getByRole('button', { name: 'Delete' }).press('Enter');
  await expect(item('src')).toHaveCount(0);
  assert.equal(await present(join(site, 'src', 'main.ts')), false);
  await expect(finder.locator('[data-body] :focus')).toHaveCount(1);
  await keyboard.press('ControlOrMeta+e');
  await expect(finder.locator('[data-place="Volumes/Site"]')).toHaveCount(0);
  await expect(item('Archive')).toBeFocused();
  assert.deepEqual(errors, []);
});

test('列表自动更新时选中和滚动不变；读不到的文件说明原因；图片用预览打开', async t => {
  const fixture = await desktopFixture(t);
  const { page, helpers, finder, site, item, toast, errors } = fixture;
  await Promise.all(
    Array.from({ length: 300 }, (_, i) =>
      writeFile(join(site, 'src', `file-${String(i).padStart(3, '0')}.txt`), `${i}`)
    )
  );
  await cp(new URL('../../apps/web/public/icons/apple-touch-icon.png', import.meta.url), join(site, 'logo.png'));
  const sheet = await page.context().newPage();
  await sheet.setContent('<p>Remote PDF</p>');
  await writeFile(join(site, 'guide.pdf'), await sheet.pdf());
  await sheet.close();
  await writeFile(join(site, 'huge.txt'), '');
  await truncate(join(site, 'huge.txt'), 65 * 1024 * 1024);
  await fixture.openShare('Site');
  await item('logo.png').dblclick();
  const preview = helpers.win('preview');
  await expect(preview.locator('img').first()).toHaveJSProperty('naturalWidth', 180);
  await preview.locator('.tl .c').click();
  await item('logo.png').press(' ');
  await expect(page.locator('app-quick-look img')).toHaveJSProperty('naturalWidth', 180);
  await page.keyboard.press('Escape');
  await item('guide.pdf').dblclick();
  await expect(preview).toContainText('Page 1 of 1');
  await expect(preview.locator('[data-pv-canvas]')).toBeVisible();
  await preview.locator('.tl .c').click();
  await item('credentials.json').dblclick();
  await expect(toast).toContainText('This item is locked');
  await item('huge.txt').dblclick();
  await expect(helpers.win('textedit').getByRole('alert')).toContainText('too large');
  await helpers.win('textedit').locator('.tl .c').click();

  await item('src').dblclick();
  await finder.locator('[data-view="list"]').click();
  await expect(finder.locator('[data-status]')).toContainText('302 items');
  const list = finder.locator('.fv-list-scroll');
  await list.evaluate(node => node.scrollTo(0, 2400));
  const chosen = finder.locator('[role="option"][data-name="file-100.txt"]');
  await chosen.click();
  const before = await list.evaluate(node => node.scrollTop);
  await writeFile(join(site, 'src', 'file-101.txt'), 'changed over there');
  await writeFile(join(site, 'src', 'zz-new.txt'), '');
  await rm(join(site, 'src', 'file-299.txt'));
  await rename(join(site, 'src', 'file-298.txt'), join(site, 'src', 'zz-moved.txt'));
  await expect(finder.locator('[role="option"][data-name="file-101.txt"]')).toContainText('18 bytes');
  await expect(finder.locator('[data-status]')).toContainText('302 items');
  await expect(chosen).toHaveAttribute('aria-selected', 'true');
  assert.equal(await list.evaluate(node => node.scrollTop), before);

  /* 排序、后退和前进，以及空文件夹。 */
  await list.evaluate(node => node.scrollTo(0, 0));
  /* 文件夹排在前面，最大的文件跟在后面。 */
  const largest = finder.locator('[role="option"]').nth(1);
  const bySize = finder.getByRole('button', { name: 'Sort by Size' });
  await bySize.click();
  await expect(bySize).toHaveAttribute('aria-sort', 'descending');
  await expect(largest).toHaveAttribute('data-name', 'main.ts');
  await mkdir(join(site, 'empty'));
  const back = finder.getByRole('button', { name: 'Back', exact: true });
  await back.click();
  await item('empty').dblclick();
  await expect(finder.locator('[data-body]')).toContainText('Empty folder');
  await back.click();
  await expect(item('src')).toBeVisible();
  await finder.getByRole('button', { name: 'Forward', exact: true }).click();
  await expect(finder.locator('[data-title]')).toHaveText('empty');
  assert.deepEqual(errors, []);
});

test('大文件显示进度并能取消；远程没有响应时本地操作照常；搜索里没有远程内容', async t => {
  const fixture = await desktopFixture(t);
  const { page, helpers, finder, gateway, site, item, menu, errors } = fixture;
  await fixture.openShare('Site');
  const big = join(site, '..', 'big.bin');
  await writeFile(big, '');
  await truncate(big, 1024 * 1024 * 1024);
  await finder.locator('input[type="file"]').setInputFiles(big);
  const transfer = finder.locator('[data-remote-transfer]');
  await expect(transfer.getByRole('progressbar')).toHaveJSProperty('max', 1024 * 1024 * 1024);
  await expect.poll(() => transfer.getByRole('progressbar').evaluate(node => node.value)).toBeGreaterThan(0);
  await transfer.getByRole('button', { name: 'Cancel' }).click();
  await expect(transfer).toHaveCount(0);
  await expect.poll(async () => (await readdir(site)).sort()).toEqual(['.env', 'credentials.json', 'notes.txt', 'src']);

  /* 传到一半配对被撤销：说明原因、不留半个文件；重新连上后点重试，内容完整。 */
  const part = join(site, '..', 'part.bin');
  await writeFile(part, randomBytes(200 * 1024 * 1024));
  subscribe('http.server.request.start', slowUpload);
  await finder.locator('input[type="file"]').setInputFiles(part);
  await expect.poll(() => transfer.getByRole('progressbar').evaluate(node => node.value)).toBeGreaterThan(0);
  gateway.revoke();
  await expect(transfer.getByRole('alert')).toBeVisible();
  unsubscribe('http.server.request.start', slowUpload);
  await expect.poll(async () => (await readdir(site)).sort()).toEqual(['.env', 'credentials.json', 'notes.txt', 'src']);
  await fixture.pair();
  await expect(fixture.bar).toHaveText(`Connected to ${COMPUTER}`);
  await transfer.getByRole('button', { name: 'Try Again' }).click();
  await expect(transfer).toHaveCount(0, { timeout: 20_000 });
  await expect(item('part.bin')).toBeVisible();
  assert.ok((await readFile(part)).equals(await readFile(join(site, 'part.bin'))));

  /* 下载大文件：断线时说明原因，恢复后重试，存下来的内容完整。 */
  const downloadPart = async () => {
    await item('part.bin').click({ button: 'right' });
    await menu('Download File').click();
  };
  await page.route(`${gateway.url}/files/v1/content?**`, route => route.abort(), { times: 1 });
  await downloadPart();
  await expect(transfer.getByRole('alert')).toHaveText('Not connected to the remote computer.');
  const downloaded = page.waitForEvent('download');
  await transfer.getByRole('button', { name: 'Try Again' }).click();
  const saved = await downloaded;
  assert.equal(saved.suggestedFilename(), 'part.bin');
  assert.ok((await readFile(part)).equals(await readFile(await saved.path())));
  await expect(transfer).toHaveCount(0);

  const waiting = [];
  await page.route(`${gateway.url}/files/v1/**`, route => void waiting.push(route));
  await item('src').dblclick();
  await expect(finder.locator('[data-body]')).toContainText('Loading');
  await finder.locator('[data-place="Documents"]').click();
  await finder.locator('[data-body]').click({ button: 'right', position: { x: 500, y: 400 } });
  await menu('New Folder').click();
  await page.locator('[data-rename-input]').fill('local work');
  await page.keyboard.press('Enter');
  await expect(item('local work')).toBeVisible({ timeout: 2000 });
  assert.ok(waiting.length > 0);
  await helpers.spotlight('notes.txt');
  const results = page.locator('#spot').getByRole('option');
  await expect(results.first()).toBeVisible();
  await expect(results.filter({ hasText: /^\s*notes\.txt/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await Promise.all(waiting.map(route => route.continue().catch(() => undefined)));
  assert.deepEqual(errors, []);
});

test('「网络」里每台电脑说明自己的情况；同名的共享文件夹各有位置；登记完回到「网络」', async t => {
  const fixture = await desktopFixture(t, { locale: 'zh-CN' });
  const { page, helpers, finder, site, item, bar, words, settings, addComputer, startGateway, errors } = fixture;
  const twin = join(site, '..', 'other', 'Site');
  await mkdir(twin, { recursive: true });
  await writeFile(join(twin, 'twin.txt'), 'twin');
  const folders = createShared();
  folders.set([{ ...(await inspectFolder(twin)), writable: false }]);
  const [studio, empty, old] = await Promise.all([
    startGateway({ folders }),
    startGateway({ folders: createShared() }),
    startGateway({})
  ]);
  await finder.locator('[data-body]').click({ position: { x: 560, y: 380 } });
  await helpers.launch(words.settings);
  await settings.locator('[data-sec="remote-targets"]').click();
  await addComputer('工作室', studio.url);
  await addComputer('空电脑', empty.url);
  await addComputer('旧版本', old.url);
  await addComputer('只有终端', 'http://127.0.0.1:9', words.terminal);
  await addComputer('关机了', 'http://127.0.0.1:10');
  await settings.locator('.tl .c').click();
  await expect(finder.locator('[data-place="Network"]')).toHaveAttribute('aria-current', 'true');
  await expect(bar).toHaveText('打开一台电脑，查看它共享的文件夹。');
  await expect(finder.locator('.fitem')).toHaveCount(6);

  const look = async (name, gateway) => {
    await finder.locator('[data-place="Network"]').click();
    await item(name).dblclick();
    if (gateway) await fixture.pair(gateway);
  };
  await look('只有终端');
  await expect(bar).toHaveText('登记 只有终端 时没有允许访问文件，可以在设置里打开。');
  await expect(finder.getByRole('button', { name: '打开设置…' })).toBeVisible();
  await look('旧版本', old);
  await expect(bar).toHaveText('旧版本 上的 Mica 还不能共享文件夹，请更新后再试。');
  await look('空电脑', empty);
  await expect(finder.locator('[data-body]')).toContainText('空电脑 没有共享文件夹。');
  await look('关机了', studio);
  await expect(finder.getByRole('status')).toContainText(['无法连接网关。']);

  await look(COMPUTER, fixture.gateway);
  await item('Site').dblclick();
  await expect(item('notes.txt')).toBeVisible();
  await look('工作室', studio);
  await item('Site').dblclick();
  await expect(item('twin.txt')).toBeVisible();
  await expect(bar).toHaveText('已连接到 工作室 · 只读');
  await expect(finder.locator('[data-place="Volumes/Site 2"]')).toHaveAttribute('aria-current', 'true');
  await expect(finder.locator('[data-place="Volumes/Site"]')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(finder.locator('[data-place="Network"]')).toHaveAttribute('aria-current', 'true');
  assert.deepEqual(errors, []);
});

test('编辑期间远程也改了：保存时不覆盖，只用键盘就能另存副本、放弃或替换', async t => {
  const fixture = await desktopFixture(t);
  const { page, helpers, site, item, errors } = fixture;
  const { keyboard } = page;
  await fixture.openShare('Site');
  await item('notes.txt').dblclick();
  const editor = helpers.win('textedit');
  const text = editor.getByRole('textbox').first();
  const status = editor.getByRole('status').first();
  const dialog = editor.getByRole('alertdialog');
  const remote = () => readFile(join(site, 'notes.txt'), 'utf8');
  /** 先在窗口里留下没保存的更改，再让远程变，然后保存。 */
  const collide = async (mine, theirs) => {
    await text.press('ControlOrMeta+a');
    await keyboard.type(mine);
    await writeFile(join(site, 'notes.txt'), theirs);
    await keyboard.press('ControlOrMeta+s');
    await expect(dialog).toContainText('Which version do you want to keep?');
    assert.equal(await remote(), theirs);
  };
  const choose = async name => {
    const button = dialog.getByRole('button', { name, exact: true });
    for (let step = 0; step < 4 && !(await button.evaluate(node => node === document.activeElement)); step++)
      await keyboard.press('Tab');
    await expect(button).toBeFocused();
    await keyboard.press('Enter');
  };
  await expect(text).toHaveText('first line');

  await collide('mine 1', 'theirs 1');
  await keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(text).toHaveText('mine 1');
  assert.equal(await remote(), 'theirs 1');
  await keyboard.press('ControlOrMeta+s');
  await choose('Discard Mine');
  await expect(text).toHaveText('theirs 1');
  assert.equal(await remote(), 'theirs 1');

  await collide('mine 2', 'theirs 2');
  await choose('Replace with Mine');
  await expect(status).toHaveText('Saved');
  assert.equal(await remote(), 'mine 2');

  await collide('mine 3', 'theirs 3');
  await choose('Save Mine as a Copy…');
  await page.locator('[data-file-panel] [data-fp-name]').fill('mine.txt');
  await keyboard.press('Enter');
  await expect(status).toHaveText('Saved');
  assert.equal(await remote(), 'theirs 3');
  assert.equal(await readFile(join(site, 'mine.txt'), 'utf8'), 'mine 3');
  assert.deepEqual(errors, []);
});

test('拖放、改名、同名处理和拒绝删除：同一共享里移动，跨磁盘复制，不覆盖已有的文件', async t => {
  const fixture = await desktopFixture(t);
  const { page, finder, site, item, toast, menu, errors } = fixture;
  await fixture.openShare('Site');
  await item('notes.txt').dragTo(item('src'));
  await expect(item('notes.txt')).toHaveCount(0);
  assert.equal(await readFile(join(site, 'src', 'notes.txt'), 'utf8'), 'first line');

  await item('src').dragTo(finder.locator('[data-place="Documents"]'));
  await finder.locator('[data-place="Documents"]').click();
  await expect(item('src')).toBeVisible();
  await expect(item('src 2')).toHaveCount(0);
  assert.equal(await present(join(site, 'src', 'main.ts')), true);
  await finder.locator('[data-place="Volumes/Site"]').click();

  await item('src').dblclick();
  await writeFile(join(site, 'src', 'taken.txt'), 'taken');
  await expect(item('taken.txt')).toBeVisible();
  const rename = async (from, to) => {
    await item(from).click({ button: 'right' });
    await menu('Rename').click();
    await page.locator('[data-rename-input]').fill(to);
    await page.keyboard.press('Enter');
  };
  await rename('notes.txt', 'renamed.txt');
  await expect(item('renamed.txt')).toBeVisible();
  await rename('renamed.txt', 'taken.txt');
  await expect(page.getByRole('alertdialog')).toContainText(/already/);
  /* 第一次关掉提示、回到改名，第二次放弃改名。 */
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-rename-input]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-rename-input]')).toHaveCount(0);
  await expect(toast).toHaveText('');
  assert.equal(await readFile(join(site, 'src', 'taken.txt'), 'utf8'), 'taken');
  assert.equal(await readFile(join(site, 'src', 'renamed.txt'), 'utf8'), 'first line');

  /* 里面有已锁定的文件时，整个文件夹都不删。 */
  await finder.locator('[data-place="Volumes/Site"]').click();
  await mkdir(join(site, 'config'));
  await writeFile(join(site, 'config', '.env'), 'TOKEN=1');
  await writeFile(join(site, 'config', 'plain.txt'), 'plain');
  await item('config').click({ button: 'right' });
  await menu('Delete…').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(toast).toContainText('locked');
  await expect(item('config')).toBeVisible();
  assert.deepEqual((await readdir(join(site, 'config'))).sort(), ['.env', 'plain.txt']);

  /* 正看着的时候，那台电脑改成只读、撤销配对、移除共享：桌面跟着变，并说明原因。 */
  const { folders, gateway, bar } = fixture;
  const share = await inspectFolder(site);
  folders.set([{ ...share, writable: false }]);
  await expect(bar).toHaveText(`Connected to ${COMPUTER} · Read-only`);
  gateway.revoke();
  await expect(bar).toContainText('Enter the pairing code shown in Mica.');
  await expect(item('config')).toBeVisible();
  folders.set([]);
  await fixture.pair();
  await expect(finder.locator('[data-body]')).toContainText('no longer on the remote computer');
  assert.deepEqual(errors, []);
});

test('断线后看过的照常能看，没看过的说明要连接；断线时补齐远程的变化，两个标签页只上传一次', async t => {
  const fixture = await desktopFixture(t);
  const { page, helpers, finder, gateway, site, item, bar, errors } = fixture;
  const tokens = [];
  page.context().on('response', async response => {
    if (response.url() === `${gateway.url}/pair` && response.ok()) tokens.push((await response.json()).token);
  });
  const same = join(site, 'src', 'same.txt');
  await writeFile(same, 'aaaa');
  const { atime, mtime } = await stat(same);
  await fixture.openShare('Site');
  await item('src').dblclick();
  await expect(item('deep')).toBeVisible();
  await finder.locator('[data-place="Volumes/Site"]').click();
  await item('src').dblclick();
  await item('same.txt').dblclick();
  const editor = helpers.win('textedit');
  const text = editor.getByRole('textbox').first();
  await expect(text).toHaveText('aaaa');
  await editor.locator('.tl .c').click();
  await finder.locator('[data-place="Volumes/Site"]').click();
  await item('notes.txt').dblclick();
  await expect(text).toHaveText('first line');

  fixture.cut();
  await expect(bar).toContainText('Trying again… Showing files as of');
  await text.press('ControlOrMeta+a');
  await page.keyboard.type('written offline');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(editor.getByRole('status').first()).toHaveText('Waiting to upload');
  await editor.locator('.tl .c').click();
  await item('src').dblclick();
  await expect(item('deep')).toBeVisible();
  await item('deep').click();
  await page.keyboard.press('ControlOrMeta+Backspace');
  await expect(fixture.toast).toContainText('Not connected');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await item('deep').dblclick();
  await expect(finder.locator('[data-body]')).toContainText('Not connected to the remote computer.');

  /* 断线期间远程新增、修改、改名、删除，还有保留旧时间的覆盖和换成同名的另一个文件夹。 */
  await writeFile(join(site, 'src', 'added.txt'), 'added');
  await rm(join(site, 'src', 'main.ts'));
  await writeFile(same, 'bbbb');
  await utimes(same, atime, mtime);
  await rm(join(site, 'src', 'deep'), { recursive: true });
  await mkdir(join(site, 'src', 'swap'));
  await writeFile(join(site, 'src', 'swap', 'second.txt'), 'second');
  await rename(join(site, 'src', 'swap'), join(site, 'src', 'deep'));

  const uploads = [];
  page.context().on('request', request => {
    if (request.method() === 'PUT' && request.url().startsWith(gateway.url)) uploads.push(request.url());
  });
  await page.reload();
  await helpers.restored();
  const other = await fixture.openPage();
  await expect(other.finder.locator('[data-place="Volumes/Site"]')).toBeVisible();
  fixture.mend();
  await finder.locator('[data-place="Volumes/Site"]').click();
  await expect(bar).toContainText('1 waiting to upload');
  await fixture.pair();
  await expect(bar).toHaveText(`Connected to ${COMPUTER}`);
  await expect.poll(() => readFile(join(site, 'notes.txt'), 'utf8')).toBe('written offline');
  await other.finder.locator('[data-place="Volumes/Site"]').click();
  await other.pair();
  await expect(other.bar).toHaveText(`Connected to ${COMPUTER}`);
  assert.equal(uploads.length, 1);
  await other.item('src').dblclick();
  await expect(other.item('added.txt')).toBeVisible();
  assert.deepEqual(await other.names(), ['deep', 'added.txt', 'same.txt']);
  await other.item('same.txt').dblclick();
  await expect(other.helpers.win('textedit').getByRole('textbox').first()).toHaveText('bbbb');
  await other.helpers.win('textedit').locator('.tl .c').click();
  await other.item('deep').dblclick();
  await expect(other.item('second.txt')).toBeVisible();

  /* 远程的内容只在单独的缓存里，桌面的库（备份的来源）里没有；配对凭据哪里都不存。推出后缓存清空。 */
  const holds = text =>
    other.page.evaluate(async wanted => {
      const found = { cache: false, desktop: false, storage: JSON.stringify({ ...localStorage }).includes(wanted) };
      for await (const [name, handle] of await navigator.storage.getDirectory())
        if (/\.sqlite(-wal|-journal)?$/.test(name))
          found[name.includes('-remote-') ? 'cache' : 'desktop'] ||= new TextDecoder('latin1')
            .decode(await (await handle.getFile()).arrayBuffer())
            .includes(wanted);
      return found;
    }, text);
  const kept = () =>
    other.page.evaluate(async () => {
      let count = 0;
      for await (const [name, handle] of await navigator.storage.getDirectory())
        if (name.endsWith('-content')) count += (await Array.fromAsync(handle.keys())).length;
      return count;
    });
  assert.deepEqual(await holds('credentials.json'), { cache: true, desktop: false, storage: false });
  assert.equal(tokens.length, 3);
  for (const token of tokens) assert.deepEqual(await holds(token), { cache: false, desktop: false, storage: false });
  assert.ok((await kept()) > 0);
  await other.finder.locator('[data-remote-eject]').click();
  await expect(other.finder.locator('[data-place="Volumes/Site"]')).toHaveCount(0);
  await expect.poll(kept).toBe(0);
  assert.deepEqual(errors, []);
});

test('配对一次以后：刷新后自动连上并接着看；本人断开就不自己连回去；换了配对码要重新输入', async t => {
  const fixture = await desktopFixture(t, { locale: 'zh-CN', pairingCode: 'office-mac-code-42' });
  const { page, helpers, finder, gateway, site, item, bar, errors } = fixture;
  await fixture.openShare('Site');
  await page.reload();
  await finder.waitFor({ timeout: 30_000 });
  await finder.locator('[data-place="Volumes/Site"]').click();
  await expect(bar).toHaveText(`已连接到 ${COMPUTER}`);
  await expect(finder.locator('[data-remote-code]')).toHaveCount(0);
  await writeFile(join(site, 'later.txt'), 'later');
  await expect(item('later.txt')).toBeVisible();

  await page.getByRole('button', { name: /^远程网关/u }).click();
  const panel = page.getByRole('dialog', { name: '远程网关', exact: true });
  await panel.getByRole('button', { name: '断开网关', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(bar).toContainText(`已和 ${COMPUTER} 断开。`);
  await wait(2500);
  await expect(bar).toContainText(`已和 ${COMPUTER} 断开。`);
  await expect(item('later.txt')).toBeVisible();
  await finder.locator('[data-remote-resume]').press('Enter');
  await expect(bar).toHaveText(`已连接到 ${COMPUTER}`);
  await expect
    .poll(() => finder.locator('[data-body]').evaluate(body => body.contains(document.activeElement)))
    .toBe(true);

  gateway.replaceCode('office-mac-code-43');
  await expect(bar).toContainText(`没有连接到 ${COMPUTER}。请输入 Mica 里显示的配对码。`);
  await finder.locator('[data-remote-code]').fill('office-mac-code-42');
  await finder.locator('[data-remote-connect]').click();
  await expect(finder.getByRole('status')).toContainText(['配对码不对，或已经在 Mica 里更换。']);
  await finder.locator('[data-remote-code]').fill('office-mac-code-43');
  await finder.locator('[data-remote-connect]').click();
  await expect(bar).toHaveText(`已连接到 ${COMPUTER}`);

  /* 另一个桌面接手：说明情况，由本人决定要不要接回来。 */
  const second = await fixture.openPage();
  await second.finder.locator('[data-place="Volumes/Site"]').click();
  await expect(second.bar).toContainText(`另一个桌面正连着 ${COMPUTER}。`);
  await second.finder.locator('[data-remote-resume]').click();
  await expect(second.bar).toHaveText(`已连接到 ${COMPUTER}`);
  await expect(bar).toContainText(`另一个桌面正连着 ${COMPUTER}。`);
  await wait(1500);
  await expect(second.bar).toHaveText(`已连接到 ${COMPUTER}`);
  assert.deepEqual(errors, []);
  assert.equal(await helpers.win('finder').count(), 1);
});
