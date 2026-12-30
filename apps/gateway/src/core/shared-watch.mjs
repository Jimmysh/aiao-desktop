import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { reasonOf } from './shared-files.mjs';

const MAX_WATCHED = 64;
const SETTLE_MS = 100;
/** 系统监听可能漏事件，再按间隔核对一次；这一层列得慢时自动拉长，核对本身最多占百分之五的时间。 */
const POLL_MS = 5000;
const POLL_SHARE = 20;

/**
 * 告诉桌面它正在看的文件夹变了（ADESK-US-223）。只监听桌面说明正在看的那几层，不扫整个共享；
 * 通知里只有「哪个文件夹变了」，内容由桌面按接口自己取。
 */
export function sharedWatch({ folders, files }, send, { settleMs = SETTLE_MS, pollMs = POLL_MS } = {}) {
  const watched = new Map();
  const keyOf = (share, path) => `${share}\0${path}`;

  async function signature(share, path) {
    const hash = createHash('sha256');
    let after;
    do {
      const page = await files.list(share, path, { after });
      for (const { id, version, blocked } of page.entries) hash.update(`${id}\0${version}\0${blocked ?? ''}\n`);
      after = page.next;
    } while (after !== undefined);
    return hash.digest('hex');
  }

  function begin(share, path) {
    const state = { closed: false, last: undefined, settle: undefined, poll: undefined, watcher: undefined };
    const notify = () => {
      if (!state.closed) send({ kind: 'folders_changed', share, path });
    };
    const touched = () => {
      /* 连续写入时不断重新计时会一直等不到通知，所以第一次变化后固定等这么久。 */
      state.settle ??= setTimeout(() => {
        state.settle = undefined;
        notify();
      }, settleMs);
    };
    async function check() {
      const started = Date.now();
      const next = await signature(share, path).catch(reasonOf);
      if (state.closed) return;
      if (state.last !== undefined && next !== state.last) notify();
      state.last = next;
      state.poll = setTimeout(check, Math.max(pollMs, (Date.now() - started) * POLL_SHARE));
      state.poll.unref?.();
    }
    async function listen() {
      try {
        const { absolute } = await files.directory(share, path);
        if (state.closed) return;
        state.watcher = watch(absolute, touched);
        state.watcher.on('error', touched);
      } catch {
        // 文件夹不在或监听名额用完：仍靠定时核对。
      }
      /* 桌面等到这一条再列出文件夹，列出之后的变化就不会漏。 */
      if (!state.closed) send({ kind: 'folders_watching', share, path });
    }
    void listen().then(check);
    state.stop = () => {
      state.closed = true;
      clearTimeout(state.settle);
      clearTimeout(state.poll);
      state.watcher?.close();
    };
    return state;
  }

  const unsubscribe = folders.subscribe(() => send({ kind: 'folders_shares', shares: folders.list() }));

  return {
    /** 桌面每次发来完整的一份清单，多的停掉，少的补上。 */
    command(frame) {
      if (frame.kind !== 'folders_watch') return send({ kind: 'folders_error', error: 'unsupported' });
      const wanted = new Map();
      const list = Array.isArray(frame.folders) ? frame.folders : [];
      for (const item of list.slice(0, MAX_WATCHED)) {
        if (typeof item?.share !== 'string' || typeof item.path !== 'string') continue;
        wanted.set(keyOf(item.share, item.path), item);
      }
      for (const [key, state] of watched) {
        if (wanted.has(key)) continue;
        state.stop();
        watched.delete(key);
      }
      for (const [key, { share, path }] of wanted) if (!watched.has(key)) watched.set(key, begin(share, path));
    },
    close() {
      unsubscribe();
      for (const state of watched.values()) state.stop();
      watched.clear();
    }
  };
}
