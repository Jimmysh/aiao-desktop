import { expect as playwrightExpect } from 'playwright/test';

import { createHelpers } from '../harness/helpers.mjs';
import { VIEWPORT } from '../harness/session.mjs';

const expect = playwrightExpect.configure({ timeout: 15_000 });

export const codingLanguage = {
  name: 'coding-language',
  description: 'zh-CN 设备上的 cladue：开始卡片、设置弹窗与关闭后的焦点',
  keys: ['codingLanguage.startAndSettings'],
  async run(session) {
    const context = await session.browser.newContext({ viewport: VIEWPORT, locale: 'zh-CN', serviceWorkers: 'block' });
    try {
      await context.route(
        url => url.origin !== session.origin,
        route => route.abort()
      );
      const page = session.observePage(await context.newPage());
      const { launch, win } = createHelpers(page);
      await page.goto(`${session.origin}/?boot=0`, { waitUntil: 'load' });
      await win('finder').waitFor();
      await launch('cladue');
      const coding = win('coding').locator('app-remote-coding');
      await expect(coding).toContainText('可能产生费用');
      await expect(coding).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      /* AC8：开始卡片只保留环境选择与连接，不再有内联管理入口。 */
      await expect(coding).toContainText('选择运行环境');
      await expect(coding).not.toContainText('管理远程目标');
      /* 左下角齿轮打开设置弹窗：工作区（本地 / 远程项目）、模型分区与退出应用；关闭后回到会话视图。 */
      await coding.getByRole('button', { name: '设置' }).click();
      const settingsDialog = coding.getByRole('dialog', { name: '设置' });
      await expect(settingsDialog).toBeVisible();
      await expect(settingsDialog).toContainText('工作区');
      await expect(settingsDialog).toContainText('模型');
      await expect(settingsDialog).toContainText('连接网关后可以选择模型与思考强度');
      await expect(settingsDialog).toContainText('退出应用');
      await settingsDialog.getByRole('button', { name: '关闭设置' }).click();
      await expect(settingsDialog).toBeHidden();
      await expect(coding.getByRole('button', { name: '设置' })).toBeFocused();
      return { codingLanguage: { startAndSettings: true } };
    } finally {
      await context.close();
    }
  }
};
