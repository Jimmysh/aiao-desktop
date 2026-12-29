import AxeBuilder from '@axe-core/playwright';
import { expect as playwrightExpect } from 'playwright/test';

const expect = playwrightExpect.configure({ timeout: 5_000 });

/** 连着真实网关的浏览、编辑、断线与冲突在 `scripts/gateway-browser/remote-folders.spec.mjs`；这里不需要网关。 */
export const finderNetwork = {
  name: 'finder-network',
  description: '没有登记电脑时的「网络」：只用键盘打开、去登记，回来后还在原处',
  keys: ['finderNetwork.openedByKeyboard', 'finderNetwork.noViolations', 'finderNetwork.addComputerByKeyboard'],
  async run(session) {
    const { page, helpers } = session;
    await session.openDesktop();
    const finder = helpers.win('finder');
    await finder.locator('[data-body] [role="option"][tabindex="0"]').first().focus();
    await page.keyboard.press('ControlOrMeta+k');
    const network = finder.locator('[data-place="Network"]');
    await expect(network).toHaveAttribute('aria-current', 'true');
    await expect(finder.locator('[data-title]')).toHaveText('Network');
    await expect(finder.locator('[data-remote-status]')).toHaveText(
      'No computers yet. Add one that runs Mica to open its shared folders.'
    );
    const { violations } = await new AxeBuilder({ page }).include('.win[data-app="finder"]').analyze();

    const add = finder.getByRole('button', { name: 'Add Computer…' });
    await finder.locator('[data-q]').focus();
    for (let step = 0; step < 4 && !(await add.evaluate(node => node === document.activeElement)); step++)
      await page.keyboard.press('Tab');
    await expect(add).toBeFocused();
    await page.keyboard.press('Enter');
    const targets = helpers.win('settings').getByRole('region', { name: 'Remote targets' });
    await expect(targets.getByRole('button', { name: 'Add target', exact: true })).toBeVisible();
    return {
      finderNetwork: {
        openedByKeyboard: true,
        noViolations: violations.map(({ id }) => id),
        addComputerByKeyboard: true
      }
    };
  }
};
