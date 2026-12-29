import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { expect } from 'playwright/test';
import { inspectFolder } from '../../apps/gateway/src/core/shared-folders.mjs';
import { createShared } from '../../apps/gateway/src/core/shared.mjs';
import { gitHome, gitRemote, marker } from '../../apps/gateway/test/support/git-remote.mjs';
import { COMPUTER, desktopFixture } from './remote-folders-support.mjs';

/** 一个共享文件夹 Site，和隔开的 Git 设置；`git()` 相当于本人在那台电脑上直接运行。 */
async function site(t, { writable = true, config, env, programs, repository = true } = {}) {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'aiao-remote-git-')));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const machine = gitHome(outside, config);
  const root = join(outside, 'Site');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), 'one\ntwo\nthree\n');
  await writeFile(join(root, 'src/main.ts'), 'export const answer = 42;\n');
  const git = (...args) => machine.git(root, ...args);
  if (repository) {
    git('init', '--quiet');
    git('add', '.');
    git('commit', '--quiet', '--message', 'first');
  }
  const folders = createShared({ env: { ...machine.env, ...env }, programs });
  folders.set([{ ...(await inspectFolder(root)), writable }]);
  return { outside, machine, root, git, folders };
}

async function open(t, options, locale) {
  const place = await site(t, options);
  const fixture = await desktopFixture(t, { folders: place.folders, locale });
  await fixture.openShare('Site');
  const panel = fixture.finder.locator('app-finder-git');
  return {
    ...place,
    ...fixture,
    root: place.root,
    panel,
    notice: panel.locator('[data-git-notice]'),
    problem: panel.locator('[data-git-problem]'),
    file: path => panel.locator(`[data-file=${JSON.stringify(path)}]`),
    toggle: fixture.finder.locator('[data-remote-git]')
  };
}

async function accessible(page) {
  const { violations } = await new AxeBuilder({ page }).include('.win[data-app="finder"]').analyze();
  assert.deepEqual(
    violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)]),
    []
  );
}

test('初始化、暂存、提交、看历史、建分支、推送和拉取，都发生在那台电脑上', async t => {
  const fixture = await open(t, { repository: false });
  const { page, outside, machine, root, git, finder, item, menu, panel, notice, file, toggle, errors } = fixture;
  await expect(item('README.md')).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await finder.locator('[data-body]').click({ button: 'right', position: { x: 500, y: 330 } });
  await menu('Initialize Git Repository').click();
  await expect(notice).toHaveText('Repository initialized.');
  await expect(toggle).toHaveText('Git: trunk');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  assert.equal(git('branch', '--show-current').trim(), 'trunk');

  /* 只暂存一个，提交的就只有它。 */
  await file('README.md').getByRole('checkbox').click();
  await expect(file('README.md').getByRole('checkbox')).toBeChecked();
  await panel.getByLabel('Commit message').fill('First commit\n\n中文说明');
  await panel.locator('[data-git-commit]').click();
  await expect(notice).toHaveText('Committed.');
  await expect(panel.getByLabel('Commit message')).toHaveValue('');
  assert.equal(git('log', '--format=%an|%s').trim(), '远程作者|First commit');
  assert.equal(git('show', '--name-only', '--format=').trim(), 'README.md');

  /* 那台电脑上的改动自动出现；差异与 git diff 一致。 */
  await writeFile(join(root, 'README.md'), 'one\nTWO\nthree\n');
  await writeFile(join(root, '.env'), 'SECRET=1\n');
  await expect(file('README.md')).toBeVisible();
  await file('README.md').getByRole('button').click();
  const lines = panel.locator('[data-git-diff] .line:not(.hunk)');
  await expect(lines).toHaveText([/11one$/, /2−two$/, /2\+TWO$/, /33three$/]);
  await expect(file('.env').getByRole('checkbox')).toBeDisabled();
  await file('.env').getByRole('button').click();
  await expect(panel.locator('[data-git-diff]')).toContainText('may contain passwords or keys');
  await expect(panel.locator('[data-git-diff]')).not.toContainText('SECRET');
  await accessible(page);

  /* 放弃改动要先确认；取消时什么都不变。 */
  await file('README.md').getByRole('button').click();
  await panel.locator('[data-git-discard]').click();
  const dialog = finder.getByRole('alertdialog');
  await expect(dialog).toContainText('You can’t undo this.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'one\nTWO\nthree\n');
  await panel.locator('[data-git-discard]').click();
  await dialog.locator('[data-git-discard-confirm]').click();
  await expect(notice).toHaveText('Changes discarded.');
  await expect(file('README.md')).toHaveCount(0);
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'one\ntwo\nthree\n');

  /* 新建分支并提交，历史里两次都在。 */
  await panel.locator('[data-git-branch]').click();
  await menu('New Branch…').click();
  await expect(panel.locator('[data-git-branch-name]')).toBeFocused();
  await page.keyboard.type('feature/one');
  await page.keyboard.press('Enter');
  await expect(notice).toHaveText('Now on feature/one.');
  await expect(toggle).toHaveText('Git: feature/one');
  await panel.locator('[data-git-all]').click();
  await expect(notice).toHaveText('Staged changes: 1.');
  await panel.getByLabel('Commit message').fill('Second');
  await panel.getByLabel('Commit message').press('ControlOrMeta+Enter');
  await expect(notice).toHaveText('Committed.');
  await panel.locator('[data-git-tab="history"]').click();
  await expect(panel.locator('[data-git-commits] li')).toHaveCount(2);
  await expect(panel.locator('[data-git-commits] li').first()).toContainText('Second');
  await panel.locator('[data-git-tab="changes"]').click();

  /* 推送、拉取，以及分叉时停下。 */
  const remote = await gitRemote(t, outside, machine);
  const { url, path } = remote.create('site.git');
  git('remote', 'add', 'origin', url);
  await panel.locator('[data-git-refresh]').click();
  await panel.locator('[data-git-push]').click();
  await expect(notice).toHaveText('Pushed.');
  assert.equal(machine.git(path, 'rev-parse', 'feature/one'), git('rev-parse', 'HEAD'));
  const other = join(outside, 'other');
  await machine.connect(outside, 'clone', '--quiet', '--branch', 'feature/one', url, other);
  await writeFile(join(other, 'there.txt'), 'there\n');
  machine.git(other, 'add', '.');
  machine.git(other, 'commit', '--quiet', '--message', 'from there');
  await machine.connect(other, 'push', '--quiet');
  await panel.locator('[data-git-fetch]').click();
  await expect(panel.locator('[data-git-pull]')).toHaveText('Pull (1)');
  await panel.locator('[data-git-pull]').click();
  await expect(notice).toHaveText('Up to date.');
  assert.equal(await readFile(join(root, 'there.txt'), 'utf8'), 'there\n');
  machine.git(other, 'commit', '--quiet', '--allow-empty', '--message', 'again');
  await machine.connect(other, 'push', '--quiet');
  git('commit', '--quiet', '--allow-empty', '--message', 'mine');
  await panel.locator('[data-git-push]').click();
  await expect(fixture.problem).toContainText('have both changed');
  await accessible(page);

  /* 收起面板回到文件；拉下来的文件已经在列表里。 */
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await expect(item('there.txt')).toBeVisible();
  await item('src').dblclick();
  await expect(toggle).toHaveText('Git: feature/one');
  await finder.locator('[data-more]').click();
  await expect(menu('New Folder')).toBeVisible();
  await expect(menu('Initialize Git Repository')).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('只用键盘完成初始化、暂存、提交、放弃和推送，中文界面', async t => {
  const fixture = await open(t, { repository: false }, 'zh-CN');
  const { page, outside, machine, root, git, finder, item, panel, notice, file, toggle, errors } = fixture;
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const focused = () => page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200) ?? '');
  /** 一直按 Tab（目标在前面时按 Shift+Tab），直到焦点落在 `target` 上。 */
  const tabTo = async target => {
    const before = await target.evaluate(
      node => !!(document.activeElement.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)
    );
    for (let index = 0; index < 40; index++) {
      if (await target.evaluate(node => node === document.activeElement)) return;
      await press(before ? 'Shift+Tab' : 'Tab');
    }
    assert.fail(`Tab 到不了：${await focused()}`);
  };
  await expect(item('README.md')).toBeVisible();
  await finder.locator('[data-more]').focus();
  await press('Enter');
  await page.getByRole('menuitem', { name: '初始化 Git 仓库' }).waitFor();
  for (let index = 0; index < 12; index++) {
    const label = await page.evaluate(() => {
      const menu = document.activeElement;
      const id = menu?.getAttribute('aria-activedescendant');
      return id ? document.getElementById(id)?.textContent : '';
    });
    if (label?.includes('初始化 Git 仓库')) break;
    await press('ArrowDown');
  }
  await press('Enter');
  await expect(notice).toHaveText('已初始化仓库。');
  await expect(notice).toHaveAttribute('role', 'status');
  /* 打开它的菜单和文件列表都收起了，焦点接到面板上。 */
  await expect(panel.locator('[data-git-branch]')).toBeFocused();

  await tabTo(panel.getByLabel('提交说明'));
  await page.keyboard.type('第一次提交');
  await tabTo(file('README.md').getByRole('checkbox'));
  await expect(file('README.md').getByRole('checkbox')).toHaveAccessibleName('暂存“README.md”');
  await press('Space');
  await expect(notice).toHaveText('已暂存 1 个文件。');
  /* 做完之后焦点还在原处，可以接着往下选。 */
  await expect(file('README.md').getByRole('checkbox')).toBeFocused();
  await expect(file('README.md').getByRole('button')).toHaveAccessibleName('README.md 新文件');
  await tabTo(file('src/main.ts').getByRole('checkbox'));
  await press('Space');
  await expect(notice).toHaveText('已暂存 2 个文件。');
  await tabTo(panel.locator('[data-git-commit]'));
  await press('Enter');
  await expect(notice).toHaveText('已提交。');
  assert.equal(git('log', '--format=%s').trim(), '第一次提交');

  await writeFile(join(root, 'README.md'), 'changed\n');
  await expect(file('README.md')).toBeVisible();
  await tabTo(file('README.md').getByRole('button'));
  await press('Enter');
  await expect(panel.locator('[data-git-diff] .line.add')).toContainText('changed');
  await tabTo(panel.locator('[data-git-discard]'));
  await press('Enter');
  await expect(finder.getByRole('alertdialog')).toHaveAccessibleName('要放弃对“README.md”的改动吗？');
  await tabTo(finder.locator('[data-git-discard-confirm]'));
  await press('Enter');
  await expect(notice).toHaveText('已放弃改动。');
  /* 按钮和这个文件都没了，焦点交给分支按钮，不会丢到桌面上。 */
  await expect(panel.locator('[data-git-branch]')).toBeFocused();
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'one\ntwo\nthree\n');

  const remote = await gitRemote(t, outside, machine);
  const { url, path } = remote.create('site.git');
  git('remote', 'add', 'origin', url);
  await tabTo(panel.locator('[data-git-refresh]'));
  await press('Enter');
  await expect(panel.locator('[data-git-push]')).toHaveText('推送');
  await tabTo(panel.locator('[data-git-push]'));
  await press('Enter');
  await expect(notice).toHaveText('已推送。');
  assert.equal(machine.git(path, 'rev-parse', 'trunk'), git('rev-parse', 'HEAD'));
  await accessible(page);
  await tabTo(toggle);
  await press('Enter');
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeFocused();
  assert.deepEqual(errors, []);
});

test('不能完成时说明原因：没有身份、远端要登录、会覆盖改动、需要过滤程序；仓库里的程序没有运行', async t => {
  const fixture = await open(t, { config: '', repository: false });
  const { outside, machine, root, git, page, finder, panel, notice, problem, file, errors } = fixture;
  const { marks, program } = marker(outside);
  git('init', '--quiet');
  git('add', 'README.md', 'src/main.ts');
  git('-c', 'user.name=Owner', '-c', 'user.email=o@example.com', 'commit', '--quiet', '--message', 'first');
  await finder.locator('[data-nav="back"]').click();
  await finder.locator('[data-nav="fwd"]').click();
  await fixture.toggle.click();
  for (const name of ['pre-commit', 'post-commit', 'pre-push', 'post-checkout'])
    program(join(root, '.git/hooks', name), name);

  await writeFile(join(root, 'README.md'), 'mine\n');
  await file('README.md').getByRole('checkbox').click();
  await expect(notice).toHaveText('Staged changes: 1.');
  await expect(panel).toContainText('Commit hooks don’t run');
  await panel.getByLabel('Commit message').fill('No author');
  await panel.locator('[data-git-commit]').click();
  await expect(problem.getByRole('alert')).toContainText('doesn’t know your name and email');
  await expect(panel.getByLabel('Commit message')).toHaveValue('No author');
  git('config', 'user.name', 'Owner');
  git('config', 'user.email', 'o@example.com');
  await panel.locator('[data-git-commit]').click();
  await expect(notice).toHaveText('Committed.');
  await expect(problem).toHaveCount(0);

  const remote = await gitRemote(t, outside, machine);
  remote.mode = 'login';
  git('remote', 'add', 'origin', remote.create('site.git').url);
  await panel.locator('[data-git-refresh]').click();
  await panel.locator('[data-git-push]').click();
  await expect(problem).toContainText('isn’t signed in');

  git('branch', 'other', 'HEAD~1');
  await writeFile(join(root, 'README.md'), 'not committed\n');
  await panel.locator('[data-git-branch]').click();
  await page.getByRole('menuitemcheckbox', { name: 'other' }).click();
  await expect(problem).toContainText('would overwrite changes');
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'not committed\n');

  await writeFile(join(root, '.gitattributes'), '*.psd filter=lfs\n');
  await writeFile(join(root, 'art.psd'), 'pixels');
  await expect(file('art.psd').getByRole('checkbox')).toBeDisabled();
  await expect(file('art.psd').getByRole('button')).toHaveAccessibleName(/needs a filter program such as Git LFS/);
  await assert.rejects(readFile(join(marks, 'pre-commit')));
  await assert.rejects(readFile(join(marks, 'pre-push')));

  /* 断开时说明要重新连接；草稿还在。 */
  await panel.getByLabel('Commit message').fill('draft');
  fixture.cut();
  await expect(panel).toContainText('Connect to the remote computer to use Git.');
  fixture.mend();
  await expect(panel).not.toContainText('Connect to the remote computer', { timeout: 20_000 });
  await expect(panel.getByLabel('Commit message')).toHaveValue('draft');
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
});

test('只读共享只能看；没有 Git 时说明怎么安装，能回到文件列表', async t => {
  const reading = await open(t, { writable: false });
  await writeFile(join(reading.root, 'README.md'), 'changed\n');
  await reading.toggle.click();
  await reading.file('README.md').getByRole('button').click();
  await expect(reading.panel.locator('[data-git-diff] .line.add')).toContainText('changed');
  await expect(reading.file('README.md').getByRole('checkbox')).toBeDisabled();
  for (const name of ['commit', 'push', 'fetch', 'all', 'discard'])
    await expect(reading.panel.locator(`[data-git-${name}]`)).toHaveCount(0);
  await reading.panel.locator('[data-git-tab="history"]').click();
  await expect(reading.panel.locator('[data-git-commits]')).toContainText('first');
  assert.deepEqual(reading.errors, []);

  const empty = await mkdtemp(join(tmpdir(), 'aiao-no-git-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const PATH = process.platform === 'darwin' ? '/usr/bin' : empty;
  const missing = await open(t, { repository: false, env: { PATH, DEVELOPER_DIR: empty }, programs: [] });
  await expect(missing.item('README.md')).toBeVisible();
  await missing.finder.locator('[data-more]').click();
  await missing.menu('Initialize Git Repository').click();
  await expect(missing.problem).toContainText('xcode-select --install');
  await accessible(missing.page);
  await missing.panel.getByRole('button', { name: 'Show Files' }).click();
  await expect(missing.item('README.md')).toBeVisible();
  await expect(missing.bar).toHaveText(`Connected to ${COMPUTER}`);
  assert.deepEqual(missing.errors, []);
});
