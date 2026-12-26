import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { screenHost } from '../../apps/gateway/src/core/screen-host.mjs';
import { TEST_APP, buildHelper, buildTestWindow, helperSources, testWindow } from './remote-window-support.mjs';

/**
 * 采集程序遇到编码器故障时的真机验收（ADESK-US-220）：窗口一直静止，不会再来新画面替它补救。约半分钟。
 * 编译前把 Faults.swift 接进编码器的临时副本，产品代码里没有测试开关。
 * 要求运行它的终端已有 macOS「屏幕录制」授权，不进 CI。
 * 用法：node scripts/gateway-browser/remote-window-faults.verify.mjs [存放结果的目录]
 */
const VERIFY = resolve(import.meta.dirname, '../../apps/gateway/native/screen/verify');
const ENTRY = 'done: @escaping (Encoded) -> Void) {\n';

async function faultyHelper(directory) {
  const sources = await helperSources();
  const encoder = sources.find(path => basename(path) === 'Encoder.swift');
  const code = await readFile(encoder, 'utf8');
  assert.equal(code.split(ENTRY).length, 2, '编码器的入口变了，故障没有接进去');
  const copy = join(directory, 'Encoder.swift');
  await writeFile(
    copy,
    code.replace(ENTRY, `${ENTRY}    if let fault = Fault.next(self, image, refine: refine) { return done(fault) }\n`)
  );
  return buildHelper(directory, [...sources.filter(path => path !== encoder), copy, join(VERIFY, 'Faults.swift')]);
}

async function main() {
  const output = resolve(process.argv[2] ?? join(tmpdir(), 'aiao-remote-window'));
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), 'aiao-remote-window-faults-'));
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(directory, { recursive: true, force: true }));
  const [helper, testApp] = await Promise.all([faultyHelper(directory), buildTestWindow(directory)]);
  const source = testWindow(testApp);
  cleanup.defer(() => source.close());
  const { window } = await source.ready;
  await source.send('still');

  /** 用一种故障从采集开始看 `ms` 毫秒，返回收到的画面、结束原因与编码次数；收到就确认，和浏览器一样。 */
  async function watch(fault, ms, during) {
    const path = join(directory, fault);
    const log = `${path}.log`;
    await writeFile(path, `#!/bin/sh\nFAULT='${fault}' FAULT_LOG='${log}' exec '${helper}' "$@"\n`);
    await chmod(path, 0o755);
    const host = screenHost(path);
    if (!(await host.check())) throw new Error('运行脚本的终端没有「屏幕录制」授权');
    const seen = { frames: [], ended: null };
    const started = Promise.withResolvers();
    let live;
    const since = () => Math.round(performance.now() - live);
    const capture = host.capture(
      { window, app: TEST_APP },
      {
        status() {
          live ??= performance.now();
          started.resolve();
        },
        frame(frame) {
          seen.frames.push({ at: since(), key: frame.key, width: frame.width, height: frame.height });
          capture.ack(1);
        },
        ended(reason) {
          seen.ended = { at: since(), reason };
          started.resolve();
        }
      }
    );
    try {
      await started.promise;
      await during?.();
      await delay(ms);
      const lines = (await readFile(log, 'utf8')).trim().split('\n');
      return { ...seen, attempts: lines.length, refinements: lines.filter(line => line === 'refine').length };
    } finally {
      await host.close();
    }
  }

  const result = {
    dropNew: await watch('drop-new', 2_500),
    brokenEncoder: await watch('broken-encoder', 3_000),
    alwaysFailing: await watch('always-failing', 5_500),
    dropRefine: await watch('drop-refine', 3_000),
    /* 采集刚开始、系统还不接受更新配置时就改尺寸，也要跟上。 */
    resizeAtStart: await watch('none', 1_500, () => source.send('resize 601 401')),
    /* 只差一个像素：补齐后的编码尺寸不变，静止的窗口也要用新的宽高重送。 */
    onePixel: await watch('none', 1_500, async () => {
      await delay(1_000);
      await source.send('resize 602 401');
    })
  };
  await writeFile(join(output, 'faults.json'), `${JSON.stringify(result, null, 2)}\n`);
  for (const [name, { frames, ...rest }] of Object.entries(result))
    console.log(name, JSON.stringify({ frames: frames.length, first: frames[0], last: frames.at(-1), ...rest }));

  const { dropNew, brokenEncoder, alwaysFailing, dropRefine, resizeAtStart, onePixel } = result;
  assert.ok(dropNew.frames[0]?.key, '静止窗口丢掉的那一帧没有补上');
  assert.ok(brokenEncoder.frames[0]?.key && brokenEncoder.frames[0].at < 2_000, '编码器坏了没有换新的');
  assert.equal(alwaysFailing.ended?.reason, 'unavailable');
  assert.ok(alwaysFailing.ended.at < 5_000 && !alwaysFailing.frames.length, '一直编不出画面时没有及时结束');
  assert.equal(dropRefine.ended, null);
  assert.ok(dropRefine.frames.length && dropRefine.refinements <= 2 * dropRefine.frames.length, '补清晰的帧反复重编');
  const sizeOf = ({ frames }) => [frames.at(-1).width, frames.at(-1).height];
  assert.deepEqual(sizeOf(resizeAtStart), [601, 401]);
  assert.deepEqual([onePixel.frames[0].width, ...sizeOf(onePixel)], [601, 602, 401]);
}

await main();
