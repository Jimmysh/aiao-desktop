import AxeBuilder from '@axe-core/playwright';
import { expect as playwrightExpect } from 'playwright/test';

import { outputRoot } from '../desktop-server.mjs';
import { PREFERENCES, surgery } from '../harness/database.mjs';

const expect = playwrightExpect.configure({ timeout: 10_000 });
const TARGET = { id: 'paused-target', name: 'Old Box', system: 'macOS', address: 'http://127.0.0.1:45139' };
const label = verb => `${verb} ${TARGET.name} (${TARGET.address})`;

/** 与 `scripts/gateway-browser` 不同，这里不起网关：要验的是桌面自己的入口和已有数据。 */
const read = (session, key) =>
  surgery(session, async ({ shell }) => {
    const rows = await shell.rows(`SELECT "value" FROM "${PREFERENCES}" WHERE "key" = ?`, [key]);
    return rows.length ? JSON.parse(rows[0][0]) : null;
  });

/** 旧桌面里只授权了编码的登记和记住的配对码，形状与应用写的相同。 */
const seed = session =>
  surgery(session, ({ shell }) =>
    Promise.all(
      Object.entries({
        'remote.targets.v1': [{ ...TARGET, capabilities: ['coding', 'overlay'], authorizedAt: 1 }],
        'gateway.pairings.v1': [{ targetId: TARGET.id, origin: TARGET.address, code: 'paused-pairing-fixture' }]
      }).map(([key, value]) =>
        shell.execute(
          `INSERT INTO "${PREFERENCES}" ("key", "value", "createdAt", "updatedAt") VALUES (?, ?, datetime('now'), datetime('now'))`,
          [key, JSON.stringify(value)]
        )
      )
    )
  );

async function openExternalContent(page) {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Help', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Desktop Help', exact: true }).click();
  const help = page.getByRole('dialog', { name: 'Desktop Help', exact: true });
  const topics = await help.innerText();
  await help.locator('[data-external-content-open]').click();
  await expect(help).toContainText('standardebooks.org');
  return { help, text: `${topics}\n${await help.innerText()}` };
}

async function noEntries({ page, helpers }) {
  await expect(page.locator('#dock .di[data-app="finder"]')).toBeVisible();
  await expect(page.locator('#dock .di[data-app="coding"]')).toHaveCount(0);

  await page.locator('#dock .di[data-app="launchpad"]').click();
  const search = page.locator('#lpad [data-lq]');
  await expect(search).toBeFocused();
  await search.fill('cladue');
  await expect(page.locator('#lpad .app[data-app]')).toHaveCount(0);
  await search.fill('Remote');
  await expect(page.locator('#lpad .app[data-app="remote-window"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('#lpad')).toHaveCount(0);

  await helpers.spotlight('cladue');
  await page.waitForTimeout(400);
  await expect(page.locator('#spot [role="option"][data-app="coding"]')).toHaveCount(0);
  await expect(page.locator('#spot').getByRole('option', { name: /^cladue/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#spot')).toHaveCount(0);

  const { help, text } = await openExternalContent(page);
  expect(text).toContain('Remote data');
  expect(text).not.toMatch(/cladue|claude|anthropic/iu);
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);

  await page.getByRole('button', { name: /^Remote Gateway/ }).click();
  const gateway = page.getByRole('dialog', { name: 'Remote Gateway', exact: true });
  await expect(gateway).toContainText(TARGET.name);
  await expect(gateway).not.toContainText(/cladue|claude/iu);
  await page.keyboard.press('Escape');
  await expect(gateway).toHaveCount(0);
}

/** 只用键盘：读到暂停说明，给旧登记补上文件和远程窗口。 */
async function addCapabilities({ page, helpers }) {
  await helpers.launch('Settings');
  const settings = helpers.win('settings');
  await settings.locator('[data-sec="remote-targets"]').press('Enter');
  const pane = settings.getByRole('region', { name: 'Remote targets' });
  const row = pane.locator(`[data-target-id="${TARGET.id}"]`);
  await expect(row.locator('[data-target-paused]')).toHaveText(
    'Coding is paused in this version. The earlier authorization is kept but not used. Add another capability, or delete this target.'
  );
  await expect(row.locator('.capability')).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Pair…' })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).include('app-remote-target-pane').analyze();

  const grant = row.getByRole('button', { name: label('Add capabilities for') });
  const form = row.getByRole('form', { name: label('Add capabilities for') });
  await pane.getByRole('button', { name: 'Add target', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(grant).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(form.getByRole('checkbox', { name: 'Terminal' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(grant).toBeFocused();
  await page.keyboard.press('Space');
  await expect(form.getByRole('checkbox', { name: 'Terminal' })).toBeFocused();
  for (const name of ['Files', 'Remote windows', /^I authorize/]) {
    await page.keyboard.press('Tab');
    await expect(form.getByRole('checkbox', { name })).toBeFocused();
    await page.keyboard.press('Space');
  }
  const formViolations = (await new AxeBuilder({ page }).include('app-remote-target-pane').analyze()).violations;
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(row.locator('.capability')).toHaveText(['Files', 'Remote windows']);
  await expect(row.locator('[data-target-paused]')).toHaveText(
    'Coding is paused in this version. The earlier authorization is kept but not used.'
  );
  await expect(row.getByRole('button', { name: label('Delete') })).toBeVisible();
  return [...violations, ...formViolations].map(({ id }) => id);
}

/**
 * 暂停 Claude 编码（ADESK-US-226 AC#3、#4、#5、#7）。先在带编码的构建里固定程序坞、开着 cladue 的窗口、
 * 留一条只授权编码的登记，再在同一来源换成默认构建，最后换回来。
 */
export const codingPaused = {
  name: 'coding-paused',
  description: '带编码的桌面升级到默认构建：没有编码入口、不报错、数据还在，换回来入口恢复',
  keys: [
    'codingPaused.noEntries',
    'codingPaused.windowAndDockGone',
    'codingPaused.noNotice',
    'codingPaused.dataKept',
    'codingPaused.addCapabilitiesByKeyboard',
    'codingPaused.noViolations',
    'codingPaused.restored'
  ],
  async run(session, server) {
    const { page, helpers } = session;
    const coding = helpers.win('coding');
    const icon = page.locator('#dock .di[data-app="coding"]');
    page.setDefaultTimeout(10_000);
    await page.addInitScript(() => {
      window['__toasts'] = [];
      new MutationObserver(() => {
        const toast = document.querySelector('#toast.on');
        if (toast) window['__toasts'].push(toast.textContent?.trim());
      }).observe(document, { subtree: true, childList: true, characterData: true, attributeFilter: ['class'] });
    });
    await session.openDesktop();
    await seed(session);
    await helpers.closeAll();
    await helpers.launch('cladue');
    await expect(coding.locator('app-remote-coding')).toBeVisible();
    await icon.click({ button: 'right' });
    await page.locator('#layer-menu .mroot > .mi[data-act="options"]').click();
    await page.locator('#layer-menu .mi[data-act="add-to-dock"]').click();
    const pinned = async () => JSON.stringify(await read(session, 'dock:layout')).includes('"coding"');
    await expect.poll(pinned).toBe(true);
    await page.reload();
    await helpers.restored();
    await expect(coding).toBeVisible();

    server.switchTo(outputRoot);
    await page.reload();
    await helpers.restored();
    await expect(coding).toHaveCount(0);
    await expect(icon).toHaveCount(0);
    await expect(page.locator('[data-data-problem]')).toHaveCount(0);
    await page.waitForTimeout(2_500);
    const notices = (await page.evaluate(() => window['__toasts'])).filter(text => /cladue|restore/iu.test(text));
    await noEntries(session);
    const violations = await addCapabilities(session);
    const [targets, pairings] = [await read(session, 'remote.targets.v1'), await read(session, 'gateway.pairings.v1')];

    server.switchTo(session.distRoot);
    await page.reload();
    await helpers.restored();
    await helpers.launch('cladue');
    await expect(coding.locator('app-remote-coding')).toBeVisible();
    await coding.locator('.endpoint .env').click();
    await expect(page.getByRole('menuitemcheckbox', { name: TARGET.name })).toBeVisible();
    await page.keyboard.press('Escape');
    expect((await openExternalContent(page)).text).toMatch(/cladue[^]*api\.anthropic\.com/u);
    return {
      codingPaused: {
        noEntries: true,
        windowAndDockGone: true,
        noNotice: notices,
        dataKept:
          targets.length === 1 &&
          String(targets[0].capabilities) === 'coding,overlay,files,screen' &&
          pairings.length === 1 &&
          pairings[0].code === 'paused-pairing-fixture',
        addCapabilitiesByKeyboard: true,
        noViolations: violations,
        restored: true
      }
    };
  }
};
