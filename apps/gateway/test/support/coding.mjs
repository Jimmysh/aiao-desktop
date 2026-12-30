import { registerHooks } from 'node:module';

/** 用 `--import` 载入：同一份产物当成 `AIAO_CODING=1` 打的包来跑，带着 Claude 编码（ADESK-US-226）。 */
registerHooks({
  load: (url, context, next) =>
    url.endsWith('/features.mjs') ?
      { format: 'module', source: 'export const CODING = true;', shortCircuit: true }
    : next(url, context)
});
