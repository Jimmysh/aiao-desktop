import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium, expect } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { inspectFolder } from '../../apps/gateway/src/core/shared-folders.mjs';
import { createShared } from '../../apps/gateway/src/core/shared.mjs';

const COMPUTER = 'Office Mac';

const present = path =>
  readFile(path).then(
    () => true,
    () => false
  );

/** 两个共享文件夹：Site 可读写，Archive 只读。 */
async function sharedFolders(t) {
  const root = await mkdtemp(join(tmpdir(), 'aiao-remote-folders-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = join(root, 'Site');
  const archive = join(root, 'Archive');
  await mkdir(join(site, 'src', 'deep'), { recursive: true });
  await mkdir(archive);
  await writeFile(join(site, 'notes.txt'), 'first line');
  await writeFile(join(site, '.env'), 'TOKEN=1');
  await writeFile(join(site, 'credentials.json'), '{}');
  await writeFile(join(site, 'src', 'main.ts'), 'export const answer = 42;\n');
  await writeFile(join(site, 'src', 'deep', 'leaf.txt'), 'leaf');
  await writeFile(join(archive, 'old.txt'), 'old');
  const folders = createShared();
  folders.set([
    { ...(await inspectFolder(site)), writable: true },
    { ...(await inspectFolder(archive)), writable: false }
  ]);
  return { site, archive, folders };
}

/** 正式桌面构建 + 回环网关；登记好电脑，停在 Finder 的「网络」。`cut()` 之后桌面连不上网关，`mend()` 恢复。 */
async function desktopFixture(t) {
  const shared = await sharedFolders(t);
  const desktop = await startDesktopServer();
  t.after(() => desktop.close());
  const gateway = await startLoopback(desktop.origin, { cwd: '.', env: {}, folders: shared.folders });
  t.after(() => gateway.close());
  const browser = await chromium.launch({ args: ['--disable-gpu'] });
  t.after(() => browser.close());
  const context = await browser.newContext({
    locale: 'en-US',
    serviceWorkers: 'block',
    viewport: { width: 1320, height: 900 }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && message.text().startsWith('ERROR')) errors.push(message.text());
  });
  let reachable = true;
  const sockets = [];
  await page.routeWebSocket(`${gateway.url.replace(/^http/u, 'ws')}/chat`, socket => {
    if (!reachable) return void socket.close({ code: 1001 });
    sockets.push({ socket, server: socket.connectToServer() });
  });
  await page.route('**/*', route => {
    const { origin } = new URL(route.request().url());
    const allowed = origin === desktop.origin || (origin === gateway.url && reachable);
    return allowed ? route.continue() : route.abort();
  });
  const helpers = createHelpers(page);
  await page.goto(`${desktop.origin}/?boot=0`);
  const finder = helpers.win('finder');
  await finder.waitFor({ timeout: 30_000 });

  await finder.locator('[data-place="Network"]').click();
  await expect(finder.locator('[data-remote-status]')).toHaveText(
    'No computers yet. Add one that runs Mica to open its shared folders.'
  );
  const settings = helpers.win('settings');
  const pane = settings.getByRole('region', { name: 'Remote targets' });
  await finder.getByRole('button', { name: 'Add Computer…' }).click();
  await pane.getByRole('button', { name: 'Add target', exact: true }).click();
  await pane.getByLabel('Target name').fill(COMPUTER);
  await pane.getByLabel('Operating system').fill('macOS');
  await pane.getByLabel('Gateway address').fill(gateway.url);
  await pane.getByRole('checkbox', { name: 'Files', exact: true }).check();
  await pane.getByLabel('I authorize this target and the selected capabilities').check();
  await pane.getByRole('button', { name: 'Register target' }).click();
  await expect(pane.locator('[data-target-id]')).toContainText(COMPUTER);
  await settings.locator('.tl .c').click();

  const item = name => finder.locator(`[role="option"][data-name=${JSON.stringify(name)}]`);
  return {
    ...shared,
    page,
    helpers,
    finder,
    gateway,
    errors,
    item,
    bar: finder.locator('[data-remote-status]'),
    names: () => finder.locator('.fitem .nm').allInnerTexts(),
    toast: page.locator('#toast, .toast'),
    menu: name => page.getByRole('menuitem', { name, exact: true }),
    async pair() {
      await finder.locator('[data-remote-code]').fill(gateway.issue());
      await finder.locator('[data-remote-connect]').click();
    },
    async openShare(name) {
      await item(COMPUTER).dblclick();
      await this.pair();
      await expect(this.bar).toHaveText(`Connected to ${COMPUTER}`);
      await item(name).dblclick();
      await expect(finder.locator(`[data-place="Volumes/${name}"]`)).toHaveAttribute('aria-current', 'true');
    },
    cut() {
      reachable = false;
      for (const { socket, server } of sockets.splice(0)) {
        server.close();
        socket.close({ code: 1001, reason: 'cut by test' });
      }
    },
    mend() {
      reachable = true;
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
  await expect(finder.getByRole('status')).toContainText(['The pairing code was rejected or expired.']);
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
  await expect(editor.getByRole('status').first()).toHaveText('Saved');
  assert.equal(await readFile(join(site, 'notes.txt'), 'utf8'), 'saved from the desktop');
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
