import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'vite';

const root = join(import.meta.dirname, 'ui');
const dist = join(import.meta.dirname, '../../../dist/apps');

/**
 * Tauri 和离线 Chromium 用例加载同一份自包含脚本，不从 CDN 加载组件。
 * `coding` 为假时不带 Claude 编码（ADESK-US-226）：去掉页面里标出的几段，脚本换成空的替身。
 */
async function bundle(outDir, coding) {
  await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    resolve: { alias: coding ? {} : { './coding.js': join(root, 'coding-off.js') } },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'safari16.5',
      lib: { name: 'Mica', entry: join(root, 'app.js'), formats: ['iife'], fileName: () => 'app.js' }
    }
  });
  await Promise.all(['style.css', 'mark.svg'].map(asset => copyFile(join(root, asset), join(outDir, asset))));
  const page = await readFile(join(root, 'index.html'), 'utf8');
  const marked = coding ? /\s*<!-- \/?coding -->/gu : /\s*<!-- coding -->.*?<!-- \/coding -->/gsu;
  await writeFile(join(outDir, 'index.html'), page.replace(marked, ''));
}

/* 发布用的一份由 `AIAO_CODING=1` 决定带不带编码；另一份总是带着，编码的用例跑它。 */
await Promise.all([
  bundle(join(dist, 'gateway-ui'), process.env.AIAO_CODING === '1'),
  bundle(join(dist, 'gateway-ui-coding'), true)
]);
