import { createPrivateKey, X509Certificate } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { privateAddress, type TlsOptions } from './core/tls-listener.mjs';

/** 图形版 Mica 的局域网服务（ADESK-US-210）：开启后改在这个地址上提供 HTTPS，不再监听本机的 HTTP。 */
export interface Lan extends TlsOptions {
  enabled: boolean;
}

/** macOS 可能先弹窗询问能不能读这个文件，它没有时限；不能让本人的操作一直等着。 */
const ANSWER_MS = 5000;
/** 证书链和私钥只有几 KB；误选了大文件时不整个读进来。 */
const MAX_BYTES = 1_048_576;

const ipv4 = () =>
  Object.entries(networkInterfaces()).flatMap(([name, rows = []]) =>
    rows
      .filter(({ family, address }) => family === 'IPv4' && privateAddress(address))
      .map(({ address, internal }) => ({ name, address, internal }))
  );

/** 可以选的地址：这台 Mac 现在的私有 IPv4 地址，带上网卡名好区分。 */
export const lanAddresses = () =>
  ipv4()
    .filter(({ internal }) => !internal)
    .map(({ name, address }) => ({ name, address }));

type Read = { pem: string } | { error: 'late' | 'unreadable' };

const read = (path: string): Promise<Read> =>
  Promise.race([
    text(createReadStream(path, { end: MAX_BYTES })).then(
      pem => ({ pem }),
      () => ({ error: 'unreadable' as const })
    ),
    delay(ANSWER_MS, { error: 'late' as const }, { ref: false })
  ]);

/** 返回证书，或不能用的原因。 */
function readCertificate(pem: string, host: string): X509Certificate | string {
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) return '证书不是 PEM 格式。';
  let certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    return '证书已损坏，请重新选择。';
  }
  const now = new Date();
  if (certificate.validToDate < now) return '证书已经过期，请换一份新的。';
  if (certificate.validFromDate > now) return '证书还没到生效时间，请检查这台 Mac 的时间。';
  if (!certificate.checkIP(host)) return '证书里没有所选的地址，请用这个地址重新签发。';
  return certificate;
}

function keyProblem(pem: string, certificate: X509Certificate): string | undefined {
  /* 新旧两种写法都在文件开头写明 ENCRYPTED。 */
  if (/^(?:-----BEGIN ENCRYPTED|Proc-Type:.*ENCRYPTED)/mu.test(pem))
    return '私钥带着密码，Mica 打不开。请换成不带密码的私钥。';
  try {
    return certificate.checkPrivateKey(createPrivateKey(pem)) ? undefined : '证书和私钥不是一对，请重新选择。';
  } catch {
    return '私钥不是 PEM 格式，或已损坏。';
  }
}

/** 能不能这样开启局域网服务；返回第一条不满足的原因。缺一项都不开启，也不改用不加密的连接。 */
export async function lanProblem({ host, port, cert, key }: Lan, origin: string): Promise<string | undefined> {
  if (!origin) return '从另一台电脑连接时，不能不限来源。请先填写允许配对的桌面。';
  if (!origin.startsWith('https://')) return '从另一台电脑连接时，允许配对的桌面要用 https:// 开头的地址。';
  if (!host) return '请选择这台 Mac 的地址。';
  if (!ipv4().some(({ address }) => address === host))
    return '这台 Mac 现在没有所选的地址。请连上对应的网络，或重新选择。';
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return '局域网端口要在 1024 到 65535 之间。';
  if (!cert || !key) return '请选择证书和私钥。';
  const [certificate, secret] = await Promise.all([read(cert), read(key)]);
  for (const file of [certificate, secret])
    if ('error' in file && file.error === 'late') return '还没读到证书和私钥。如果 macOS 弹出询问，请允许后再试一次。';
  if ('error' in certificate) return '读不到证书，请检查文件的位置和权限。';
  if ('error' in secret) return '读不到私钥，请检查文件的位置和权限。';
  const checked = readCertificate(certificate.pem, host);
  return typeof checked === 'string' ? checked : keyProblem(secret.pem, checked);
}
