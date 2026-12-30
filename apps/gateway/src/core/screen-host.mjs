import { execFile, spawn } from 'node:child_process';

const REQUEST_TIMEOUT_MS = 8000;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const FRAME_HEADER_BYTES = 21;
const options = { env: { PATH: '/usr/bin:/bin' }, cwd: '/' };

/** 按长度前缀切消息；凑够一整条才拼接，大画面不反复拷贝。返回 false 表示长度不合规。 */
function messages(receive) {
  let chunks = [];
  let size = 0;
  let need = 4;
  return chunk => {
    chunks.push(chunk);
    size += chunk.length;
    while (size >= need) {
      const bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
      const length = bytes.readUInt32LE(0);
      if (length < 1 || length > MAX_MESSAGE_BYTES) return false;
      need = 4 + length;
      if (size < need) {
        chunks = [bytes];
        break;
      }
      receive(bytes[4], bytes.subarray(5, need));
      chunks = [bytes.subarray(need)];
      size -= need;
      need = 4;
    }
    return true;
  };
}

function readFrame(bytes) {
  return {
    session: bytes.readUInt32LE(0),
    sequence: bytes.readUInt32LE(4),
    key: bytes[8] === 1,
    capturedAt: bytes.readDoubleLE(9),
    width: bytes.readUInt16LE(17),
    height: bytes.readUInt16LE(19),
    data: bytes.subarray(FRAME_HEADER_BYTES)
  };
}

/** 采集程序报告的窗口样子、画面取景、输入光标和新开的窗口：只有位置、大小和窗口编号，原样交给桌面。 */
const SHAPES = ['window', 'scene', 'caret', 'opened'];

/**
 * Mica 随附的采集程序（ADESK-US-220）。查看、列应用和窗口、采集都由它完成，经匿名管道往来；
 * 它的错误输出直接丢弃，窗口标题和系统错误不进任何日志。
 */
export function screenHost(path) {
  const pending = new Map();
  let child;
  let closed = false;
  let nextId = 0;
  let nextSession = 0;
  /** 正在采集的窗口，按会话编号；一个窗口一路。 */
  const active = new Map();
  /* 最近一次检查是否已有授权；现有采集进程是否在有授权之后启动、并且一直没有失败过。 */
  let permitted = false;
  let trusted = false;
  /* 最近一次检查是否已有「辅助功能」授权。 */
  let controllable = false;

  /** 退出码 0 为真、1 为假；超时、崩溃或程序不见了都是出错，不能当成「没有授权」。 */
  const run = action =>
    new Promise((resolve, reject) => {
      execFile(path, [action], { ...options, timeout: REQUEST_TIMEOUT_MS }, error => {
        if (error && error.code !== 1) return reject(new Error('unavailable'));
        resolve(!error);
      });
    });

  async function check() {
    permitted = await run('check');
    if (!permitted) trusted = false;
    return permitted;
  }

  function end(session, reason) {
    const sink = active.get(session);
    active.delete(session);
    if (reason === 'unavailable') trusted = false;
    sink?.ended(reason);
  }

  function lost(process) {
    if (child !== process) return;
    child = undefined;
    for (const { reject } of pending.values()) reject(new Error('unavailable'));
    pending.clear();
    for (const session of [...active.keys()]) end(session, 'unavailable');
  }

  function receive(type, body) {
    if (type === 1) {
      const { session, ...frame } = readFrame(body);
      return active.get(session)?.frame(frame);
    }
    const message = JSON.parse(body.toString('utf8'));
    if (message.event) {
      const { event, session, ...shape } = message;
      const sink = active.get(session);
      if (event === 'status') sink?.status(message.state);
      if (event === 'input') sink?.blocked(message.blocked ?? null);
      if (SHAPES.includes(event)) sink?.shape(event, shape);
      if (event === 'ended') end(session, message.reason);
      return;
    }
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (!message.error) return request?.resolve(message);
    trusted = false;
    request?.reject(new Error('unavailable'));
  }

  /** 关掉标准输入就会自己退出；1 秒内没退出再强制结束。 */
  function retire(process) {
    process.stdin.end();
    const timer = setTimeout(() => process.kill('SIGKILL'), 1000);
    process.once('close', () => clearTimeout(timer));
  }

  /**
   * 采集进程一直沿用启动那一刻的授权结果。它先为列应用而启动、本人后来才授权，或者授权撤掉又给回来，
   * 都要换一个新的，否则要重启 Mica 才能用。手头有请求或正在采集时不换。
   */
  function launch() {
    if (closed) throw new Error('unavailable');
    if (child && (trusted || !permitted || pending.size || active.size)) return child;
    if (child) retire(child);
    trusted = permitted;
    const started = spawn(path, ['serve'], { ...options, stdio: ['pipe', 'pipe', 'ignore'] });
    child = started;
    const read = messages(receive);
    started.stdout.on('data', chunk => {
      if (child === started && !read(chunk)) started.kill('SIGKILL');
    });
    started.stdin.on('error', () => started.kill());
    started.once('error', () => lost(started));
    started.once('close', () => lost(started));
    return started;
  }

  const write = command => child.stdin.write(JSON.stringify(command) + '\n');

  async function request(command) {
    launch();
    const id = ++nextId;
    const { promise, resolve, reject } = Promise.withResolvers();
    pending.set(id, { resolve, reject });
    const timer = setTimeout(() => reject(new Error('unavailable')), REQUEST_TIMEOUT_MS);
    try {
      write({ ...command, id });
      return await promise;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }

  return {
    /** 每次另起进程检查：同一进程里系统会一直给出启动时的结果。 */
    check,
    /** 弹出系统授权框，并打开系统设置里的对应页面。 */
    async request() {
      await run('request');
    },
    /** 有没有「辅助功能」授权；没有它，系统会丢掉全部鼠标和键盘事件。 */
    async checkInput() {
      const before = controllable;
      controllable = await run('check-input');
      /* 和屏幕录制一样，在授权之前启动的采集进程发不出输入，要换一个新的。 */
      if (controllable && !before) trusted = false;
      return controllable;
    },
    async requestInput() {
      await run('request-input');
    },
    /** 正在运行的应用。 */
    apps: async () => (await request({ cmd: 'apps' })).apps,
    /** 装在这台 Mac 上的应用。 */
    installed: async () => (await request({ cmd: 'installed' })).apps,
    /** 按应用标识或文件路径认应用；认不出的不返回。 */
    describe: async ({ apps = [], paths = [] }) => (await request({ cmd: 'describe', apps, paths })).apps,
    icons: async (apps, size) => (await request({ cmd: 'icons', apps, size })).icons,
    /** 启动应用，或者请它重新打开窗口。 */
    async open(app) {
      await request({ cmd: 'open', app });
    },
    windows: async apps => (await request({ cmd: 'windows', apps })).windows,
    capture(target, sink) {
      const session = ++nextSession;
      const tell = command => active.has(session) && child && write({ ...command, session });
      if (!closed) launch();
      active.set(session, sink);
      if (closed) queueMicrotask(() => end(session, 'unavailable'));
      else write({ cmd: 'start', session, ...target });
      return {
        ack: count => tell({ cmd: 'ack', count }),
        refresh: () => tell({ cmd: 'refresh' }),
        input: command => tell({ ...command, cmd: 'input' }),
        arrange: command => tell({ ...command, cmd: 'arrange' }),
        close() {
          tell({ cmd: 'stop' });
          active.delete(session);
        }
      };
    },
    async close() {
      closed = true;
      const running = child;
      if (!running) return;
      const gone = new Promise(resolve => running.once('close', resolve));
      retire(running);
      await gone;
    }
  };
}
