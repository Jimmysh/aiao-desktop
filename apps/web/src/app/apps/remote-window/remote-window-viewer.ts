import type { ScreenInput } from './remote-window-input';
import {
  type Box,
  type ScreenArrangement,
  type ScreenOpened,
  type ScreenScene,
  type ScreenShape,
  isOpened,
  isScene,
  isShape,
  readCaret
} from './remote-window-shape';

/** 画面的状态：等第一帧、实时、窗口不在屏幕上、被控端锁屏、已结束。 */
export type ScreenPhase = 'opening' | 'live' | 'offscreen' | 'locked' | 'ended';

export interface ScreenViewerEvents {
  /**
   * 画一帧；`width`、`height` 是画面的实际像素，编码补齐的偶数边不画。
   * `scene` 是这一帧拍的范围；旧版 Mica 不说明，整张画面就是窗口。
   */
  draw(frame: VideoFrame, width: number, height: number, scene?: ScreenScene): void;
  phase(phase: ScreenPhase, reason?: string): void;
  /** 被控端开启时选的方式：`true` 可操作，`false` 只看。 */
  control(allowed: boolean): void;
  /** 被控端挡下了输入的原因；恢复后为 `null`。 */
  blocked(reason: string | null): void;
  /** 窗口的大小、按钮位置；0.5.0 及更早的 Mica 不报告，也不接受 {@link ScreenViewer.arrange}。 */
  shape(shape: ScreenShape): void;
  /** 远程的输入光标在窗口里的位置；不知道就是 `null`。 */
  caret(caret: Box | null): void;
  /** 那个应用新开了一个窗口，或把另一个窗口提到了最前面。 */
  opened(opened: ScreenOpened): void;
}

interface Picture {
  readonly sequence: number;
  readonly key: boolean;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;
}

interface Shown extends Picture {
  readonly scene?: ScreenScene;
}

const HEADER_BYTES = 20;
/** 连续这么多次建不起解码器或解不出画面，就说明原因并结束。 */
const DECODE_ATTEMPTS = 3;

/** 画面帧的格式见网关的 `screen-socket.mjs`；不符合时返回 null。 */
function readPicture(buffer: ArrayBuffer): Picture | null {
  if (buffer.byteLength <= HEADER_BYTES) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) !== 1) return null;
  return {
    key: view.getUint8(1) === 1,
    sequence: view.getUint32(4, true),
    width: view.getUint16(16, true),
    height: view.getUint16(18, true),
    data: new Uint8Array(buffer, HEADER_BYTES)
  };
}

/** 关键帧以 SPS 开头，起始码与 NAL 头之后的三个字节就是编码档次。 */
function codecOf(data: Uint8Array): string {
  return `avc1.${[...data.subarray(5, 8)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** 640×480 的全黑关键帧（H.264 Annex B），只用来预热解码器。 */
const WARM_UP_FRAME =
  'AAAAAWdCwB6MaAoD2moCGgIPCIRqAAAAAWjOPIAAAAABZbgABF///4eigACBH5MVk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OsVrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrwAAAAAFlAEsuAAEX///h6KAAIEfkxWTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk6xWuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuvA=';

/**
 * 页面第一次解码要多花约 0.15 秒，画面正在变化时这段时间会积压。连上目标后先解一帧，打开窗口时就不用等。
 * 解不了也不在这里报告：真正打开窗口时会说明原因。
 */
export function warmUpDecoder(): void {
  const data = Uint8Array.from(atob(WARM_UP_FRAME), char => char.charCodeAt(0));
  const decoder: VideoDecoder = new VideoDecoder({
    output: frame => {
      frame.close();
      decoder.close();
    },
    error: () => undefined
  });
  decoder.configure({ codec: codecOf(data), optimizeForLatency: true });
  decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data }));
}

/**
 * 一个远程窗口的画面连接（ADESK-US-220）：用一次性票据接入，低延迟解码，画完一帧才确认一帧。
 * 被控端按确认数控制发送，浏览器变慢时在编码之前跳过旧画面，这里不积压。
 */
export class ScreenViewer {
  private readonly lifetime = new AbortController();
  private readonly socket: WebSocket;
  private readonly sizes = new Map<number, Shown>();
  /** 最近收到的取景，对后面收到的每一帧都有效。 */
  private scene?: ScreenScene;
  private decoder?: VideoDecoder;
  private format = '';
  private failures = 0;
  private phase: ScreenPhase = 'opening';
  private controllable = false;
  private shown = 0;

  constructor(
    address: string,
    token: string,
    private readonly events: ScreenViewerEvents
  ) {
    const url = new URL('/screen', address);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const { signal } = this.lifetime;
    this.socket = new WebSocket(url.href);
    this.socket.binaryType = 'arraybuffer';
    this.socket.addEventListener('open', () => this.send({ kind: 'auth_screen', token, shapes: true }), {
      once: true,
      signal
    });
    this.socket.addEventListener('message', event => this.receive(event.data), { signal });
    this.socket.addEventListener('close', () => this.finish('disconnected'), { once: true, signal });
  }

  /** 由控制端停止：不再回报任何状态。 */
  close(): void {
    this.lifetime.abort();
    this.dropDecoder();
    this.socket.close();
  }

  /** 画布上现在是第几帧；还没有画面时为 0。 */
  frame(): number {
    return this.shown;
  }

  /** 只有被控端开启了「可操作」、画面又是实时的才发送；全部松开随时可以发。 */
  input(input: ScreenInput): void {
    if (!this.controllable || (this.phase !== 'live' && input.type !== 'release')) return;
    this.send({ kind: 'screen_input', ...input });
  }

  /** 对窗口本身的操作；窗口不在屏幕上时也要能还原它。 */
  arrange(arrangement: ScreenArrangement): void {
    if (this.controllable && this.phase !== 'ended') this.send({ kind: 'screen_arrange', ...arrangement });
  }

  private send(frame: object): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(frame));
  }

  private finish(reason: string): void {
    this.close();
    this.enter('ended', reason);
  }

  private enter(phase: ScreenPhase, reason?: string): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.events.phase(phase, reason);
  }

  private receive(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      const picture = readPicture(data);
      return picture ? this.decode(picture) : this.finish('failed');
    }
    try {
      this.control(JSON.parse(String(data)));
    } catch {
      this.finish('failed');
    }
  }

  private control(frame: {
    kind?: unknown;
    state?: unknown;
    reason?: unknown;
    mode?: unknown;
    blocked?: unknown;
  }): void {
    if (frame.kind === 'screen_started') {
      this.controllable = frame.mode === 'control';
      return this.events.control(this.controllable);
    }
    if (frame.kind === 'screen_input')
      return this.events.blocked(typeof frame.blocked === 'string' ? frame.blocked : null);
    if (frame.kind === 'screen_window' && isShape(frame)) return this.events.shape(frame);
    if (frame.kind === 'screen_caret') return this.events.caret(readCaret((frame as { caret?: unknown }).caret));
    if (frame.kind === 'screen_opened' && isOpened(frame)) return this.events.opened(frame);
    if (frame.kind === 'screen_scene' && isScene(frame)) {
      this.scene = frame;
      return;
    }
    if (frame.kind === 'screen_ended' && typeof frame.reason === 'string') return this.finish(frame.reason);
    if (frame.kind !== 'screen_status') throw new Error('protocol');
    if (frame.state === 'offscreen' || frame.state === 'locked') return this.enter(frame.state);
    if (frame.state !== 'live') throw new Error('protocol');
    // 恢复后仍要等新画面画出来，才算实时。
    if (this.phase !== 'live') this.enter('opening');
  }

  private decode(picture: Picture): void {
    // 解码器刚重建时只能从关键帧开始，之前的增量帧丢掉。
    if (!this.decoder && !picture.key) return;
    try {
      if (picture.key) this.configure(picture);
      this.sizes.set(picture.sequence, { ...picture, scene: this.scene });
      this.decoder?.decode(
        new EncodedVideoChunk({
          type: picture.key ? 'key' : 'delta',
          timestamp: picture.sequence,
          data: picture.data
        })
      );
    } catch {
      this.recover();
    }
  }

  private configure({ data, width, height }: Picture): void {
    const codec = codecOf(data);
    const format = `${codec} ${width}x${height}`;
    if (this.decoder && this.format === format) return;
    this.decoder ??= this.createDecoder();
    this.format = format;
    // 不指定硬件解码：没有硬件解码的浏览器会把它当成不支持，而软件解码同样能低延迟出画面。
    this.decoder.configure({ codec, optimizeForLatency: true });
  }

  private createDecoder(): VideoDecoder {
    const decoder: VideoDecoder = new VideoDecoder({
      output: frame => this.draw(frame),
      error: () => {
        if (this.decoder === decoder) this.recover();
      }
    });
    return decoder;
  }

  private draw(frame: VideoFrame): void {
    const sequence = frame.timestamp;
    const picture = this.sizes.get(sequence);
    for (const key of this.sizes.keys()) if (key <= sequence) this.sizes.delete(key);
    // 锁屏或离开屏幕之后才解出来的旧画面不再画。
    const shown = !!picture && (this.phase === 'opening' || this.phase === 'live');
    if (shown) {
      this.shown = sequence;
      this.events.draw(frame, picture.width, picture.height, picture.scene);
    }
    frame.close();
    this.failures = 0;
    this.send({ kind: 'screen_ack', sequence });
    if (shown) this.enter('live');
  }

  private dropDecoder(): void {
    const decoder = this.decoder;
    this.decoder = undefined;
    this.format = '';
    this.sizes.clear();
    if (decoder && decoder.state !== 'closed') decoder.close();
  }

  private recover(): void {
    this.dropDecoder();
    if (++this.failures >= DECODE_ATTEMPTS) return this.finish('decode');
    this.send({ kind: 'screen_refresh' });
  }
}
