import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture } from './artifact.mjs';
import { sidecar } from './sidecar.mjs';
import { loopbackCertificate } from './support/loopback-certificate.mjs';

const origin = 'https://desktop.aiao.io';

/** 写着 127.0.0.1、只差时间不对的两份证书：2020 年用到 2021 年，2098 年才生效。 */
const EXPIRED = `-----BEGIN CERTIFICATE-----
MIIBIDCBxqADAgECAgEBMAoGCCqGSM49BAMCMA8xDTALBgNVBAMMBHRlc3QwHhcN
MjAwMTAxMDAwMDAwWhcNMjEwMTAxMDAwMDAwWjAPMQ0wCwYDVQQDDAR0ZXN0MFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEhZGXrV0a5hLtz9aMmksUrw064tj8gJwj
BfnliZQxJi4sorGVh3XudTkpFlNVnEcUwccTOdJDpHoZoZkosg8XVaMTMBEwDwYD
VR0RBAgwBocEfwAAATAKBggqhkjOPQQDAgNJADBGAiEA0TOObeTUI82kTdweoFex
g6DBwx166Yy1WNixhsEMeP0CIQD521OB+GWjZnTj4o3HuRPBZgZ251XTpby+haNg
xMIb/Q==
-----END CERTIFICATE-----
`;
const EARLY = `-----BEGIN CERTIFICATE-----
MIIBIzCByqADAgECAgECMAoGCCqGSM49BAMCMA8xDTALBgNVBAMMBHRlc3QwIhgP
MjA5ODAxMDEwMDAwMDBaGA8yMDk5MDEwMTAwMDAwMFowDzENMAsGA1UEAwwEdGVz
dDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABIWRl61dGuYS7c/WjJpLFK8NOuLY
/ICcIwX55YmUMSYuLKKxlYd17nU5KRZTVZxHFMHHEznSQ6R6GaGZKLIPF1WjEzAR
MA8GA1UdEQQIMAaHBH8AAAEwCgYIKoZIzj0EAwIDSAAwRQIhAPVgHdRVTQeWRGHD
tfDD3bs2rYBJJbcfAGN9IOCMhThhAiAFEvOvQmuefmQqLA0X4tiUVC1GUHozfunk
+MNIHiRH6A==
-----END CERTIFICATE-----
`;

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

/** 没有采集程序的 Mica 服务，加一份写着 127.0.0.1 的证书；没有真的开到局域网上。 */
async function setup(t) {
  const { env, cli, state } = await fixture(t);
  const { tls, server } = await loopbackCertificate(t);
  const lan = { enabled: true, host: '127.0.0.1', port: await freePort(), cert: tls.cert, key: tls.key };
  const launch = () => sidecar(t, join(cli, '../native.mjs'), env);
  return { launch, lan, ca: server.cert, state: await realpath(state), file: join(state, 'mica.json') };
}

/** 用 http 或 https 发一次请求；`fetch` 不能指定信任哪份证书。 */
function ask(url, { ca, method = 'GET', headers } = {}) {
  const request = url.startsWith('https:') ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const sent = request(url, { ca, method, headers, agent: false }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() });
    });
    sent.on('error', reject).end();
  });
}

test('局域网服务缺一项就不开启，逐项说明原因；正在用的服务不受影响', { timeout: 20000 }, async t => {
  const { launch, lan, state } = await setup(t);
  const { send, close } = await launch();
  const { lan: untouched } = await send({ action: 'status' });
  const { addresses, ...defaults } = untouched;
  assert.deepEqual(defaults, { enabled: false, host: '', port: 8443, cert: '', key: '' });
  for (const { address } of addresses) assert.match(address, /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./u);
  const { endpoint } = await send({ action: 'start', port: 0 });
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:/u);

  const save = async (name, text) => {
    await writeFile(join(state, name), text);
    return join(state, name);
  };
  const other = await loopbackCertificate(t);
  const locked = join(state, 'locked.pem');
  execFileSync('openssl', ['rsa', '-in', lan.key, '-aes256', '-passout', 'pass:fixture', '-out', locked], {
    stdio: 'ignore'
  });
  const passphrase = { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'fixture' };
  const wrapped = await save('wrapped.pem', createPrivateKey(await readFile(lan.key)).export(passphrase));
  const secret = await save('secret.pem', 'x');
  await chmod(secret, 0);
  const der = await save('cert.der', new X509Certificate(await readFile(lan.cert)).raw);
  const broken = await save('broken.pem', '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n');
  const wrong = [
    [{ host: '' }, /选择这台 Mac 的地址/u],
    [{ host: '10.255.255.254' }, /现在没有所选的地址/u],
    [{ host: '0.0.0.0' }, /现在没有所选的地址/u],
    [{ port: '' }, /端口/u],
    [{ port: 80 }, /端口/u],
    [{ cert: '' }, /选择证书和私钥/u],
    [{ key: 'relative.pem' }, /选择证书和私钥/u],
    [{ cert: join(state, 'gone.pem') }, /读不到证书/u],
    [{ key: secret }, /读不到私钥/u],
    [{ cert: lan.key }, /证书不是 PEM/u],
    [{ cert: der }, /证书不是 PEM/u],
    [{ cert: broken }, /证书已损坏/u],
    [{ cert: await save('expired.pem', EXPIRED) }, /已经过期/u],
    [{ cert: await save('early.pem', EARLY) }, /生效时间/u],
    [{ key: other.tls.key }, /不是一对/u],
    [{ key: locked }, /带着密码/u],
    [{ key: wrapped }, /带着密码/u],
    [{ key: lan.cert }, /私钥不是 PEM/u]
  ];
  for (const [change, reason] of wrong) {
    const { error, ...rest } = await send({ action: 'lan_check', lan: { ...lan, ...change } });
    assert.match(error, reason);
    assert.deepEqual(rest, {});
  }
  assert.deepEqual(await send({ action: 'lan_check', lan }), {});
  const { endpoint: still, lan: saved } = await send({ action: 'status' });
  assert.equal(still, endpoint);
  assert.equal(saved.enabled, false, '只是核对，不记住');
  await close();
});

test('证书里没有所选的地址时不开启', { timeout: 10000 }, async t => {
  const { launch, lan } = await setup(t);
  const { send, close } = await launch();
  const { lan: current } = await send({ action: 'status' });
  /* 证书只写着 127.0.0.1，换成这台电脑真实的局域网地址就对不上。 */
  const [found] = current.addresses;
  if (!found) return t.skip('这台电脑没有私有地址');
  const { error } = await send({ action: 'lan_check', lan: { ...lan, host: found.address } });
  assert.match(error, /证书里没有所选的地址/u);
  await close();
});

test(
  '开启后只提供 HTTPS，配对、共享文件夹和 WebDAV 都走它；重新打开还在，启动不了时不退回不加密的连接',
  { timeout: 20000 },
  async t => {
    const { launch, lan, ca, state, file } = await setup(t);
    const site = join(state, 'Site');
    await mkdir(site);
    await writeFile(join(site, 'notes.txt'), 'first');
    const first = await launch();
    await first.send({ action: 'folder_add', paths: [site] });
    await first.send({ action: 'webdav_change', enabled: true });
    for (const [source, reason] of [
      ['', /不能不限来源/u],
      ['http://localhost:4410', /https:\/\//u]
    ])
      assert.match((await first.send({ action: 'start', origin: source, port: 0, lan })).error, reason);
    const busy = createServer().listen(lan.port, lan.host);
    await once(busy, 'listening');
    assert.match((await first.send({ action: 'start', port: 0, lan })).error, /端口被占用/u);
    busy.close();
    await once(busy, 'close');
    assert.equal((await first.send({ action: 'settings' })).lan.enabled, false, '没开成就不记住');

    const { endpoint, address, code, webdav } = await first.send({ action: 'start', port: 0, lan });
    assert.equal(endpoint, `https://127.0.0.1:${lan.port}`);
    assert.equal(address, endpoint);
    assert.equal(webdav.address, `${endpoint}/Mica/`);
    await assert.rejects(ask(endpoint.replace('https:', 'http:')), '不加密的请求没有回应');
    await assert.rejects(ask(`${endpoint}/session`), /certificate/iu);
    const paired = await ask(`${endpoint}/pair`, {
      ca,
      method: 'POST',
      headers: { origin, Authorization: `Bearer ${code}` }
    });
    const { token } = JSON.parse(paired.body);
    const files = await ask(`${endpoint}/files/v1/shares`, {
      ca,
      headers: { origin, Authorization: `Bearer ${token}` }
    });
    assert.deepEqual(
      JSON.parse(files.body).shares.map(({ name }) => name),
      ['Site']
    );
    const login = `Basic ${Buffer.from(`${webdav.user}:${webdav.password}`).toString('base64')}`;
    const mounted = await ask(`${webdav.address}Site/notes.txt`, { ca, headers: { Authorization: login } });
    assert.deepEqual(mounted, { status: 200, body: 'first' });
    await first.close();

    const second = await launch();
    assert.equal((await second.send({ action: 'settings' })).address, endpoint, '没启动时也说明会用哪个地址');
    assert.equal((await second.send({ action: 'start', port: 0 })).endpoint, endpoint);
    await second.close();

    await rm(lan.cert);
    const third = await launch();
    assert.match((await third.send({ action: 'start', port: 0 })).error, /读不到证书/u);
    assert.equal((await third.send({ action: 'status' })).endpoint, undefined);
    const off = await third.send({ action: 'start', port: 0, lan: { enabled: false } });
    assert.match(off.endpoint, /^http:\/\/127\.0\.0\.1:/u);
    assert.equal(off.lan.cert, lan.cert, '关掉以后还记着，不用重填');
    await third.close();

    /* 设置坏了一项仍算开着，说明缺什么，不会悄悄改成只监听本机。 */
    const stored = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...stored, lan: { ...lan, cert: 7 } }));
    const fourth = await launch();
    assert.match((await fourth.send({ action: 'start', port: 0 })).error, /选择证书和私钥/u);
    await fourth.close();
  }
);
