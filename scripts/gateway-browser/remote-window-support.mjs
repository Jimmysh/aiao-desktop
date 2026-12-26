import { execFile, spawn } from 'node:child_process';
import { glob, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const NATIVE = resolve(import.meta.dirname, '../../apps/gateway/native');
/** 测试窗口的应用标识与窗口标题。 */
export const TEST_APP = 'io.aiao.screen-test';
export const TEST_TITLE = 'AIAO-SCREEN-TEST-TITLE';

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${TEST_APP}</string>
<key>CFBundleName</key><string>AiaoScreenTest</string>
<key>CFBundleExecutable</key><string>TestWindow</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`;

const run = promisify(execFile);
const swiftc = (...args) => run('xcrun', ['swiftc', '-O', '-swift-version', '5', ...args]);

/** 采集程序的源文件，不含只用于验收的部分。 */
export const helperSources = async () =>
  (await Array.fromAsync(glob('screen/*.swift', { cwd: NATIVE }))).sort().map(file => join(NATIVE, file));

/** 编译一份采集程序，返回可执行文件的路径。 */
export async function buildHelper(directory, sources) {
  const helper = join(directory, 'mica-screen');
  await swiftc(...sources, '-o', helper);
  return helper;
}

/** 编译测试窗口；要有自己的 bundle id 才会出现在应用列表里。 */
export async function buildTestWindow(directory) {
  const contents = join(directory, 'TestWindow.app/Contents');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await writeFile(join(contents, 'Info.plist'), PLIST);
  const window = join(contents, 'MacOS/TestWindow');
  await swiftc(join(NATIVE, 'screen/verify/TestWindow.swift'), '-o', window);
  await run('codesign', ['--force', '--sign', '-', join(directory, 'TestWindow.app')]);
  return window;
}

/** 打开测试窗口；命令见 TestWindow.swift，每条命令执行后回窗口编号与实际像素。 */
export function testWindow(path) {
  const child = spawn(path, { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  return {
    ready: next(),
    async send(command) {
      child.stdin.write(`${command}\n`);
      return command === 'quit' ? undefined : next();
    },
    close: () => child.kill()
  };
}
