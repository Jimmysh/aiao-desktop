import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const bucket = 'aiao-gateway-downloads';
export const origin = 'https://pub-f153483b54324e1690d86beab82831e2.r2.dev';
export const root = join(import.meta.dirname, '../../..');
export const output = join(root, 'dist/apps/gateway-native');
const readVersion = () =>
  readFileSync(new URL('./src-tauri/Cargo.toml', import.meta.url), 'utf8').match(/^version = "([\d.]+)"$/mu)[1];
export const version = readVersion();
export const targets = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' };
/** 每次重新读取版本：开发导航长时间运行，改版本号后要给出新的安装包。 */
export const installer = arch => `Mica-${readVersion()}-macos-${arch}.dmg`;
export const digest = async (stream, algorithm = 'sha256', format = 'hex') => {
  const hash = createHash(algorithm);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest(format);
};
