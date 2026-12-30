import type { GatewayFrame } from './gateway-connections';

/** 被控端公布的远程窗口状态（ADESK-US-220）：是否已由本人开启；没开启时带关闭的原因。 */
export type ScreenShareState =
  | { readonly enabled: true; readonly control: boolean; readonly expiresAt: number }
  | { readonly enabled: false; readonly reason: string };

/** 没开启时的原因，与界面文案 `apps.remoteWindow.share.*` 一一对应。 */
const CLOSED_REASONS = ['off', 'stopped', 'expired', 'permission', 'shutdown'];

export function readShare(frame: GatewayFrame): ScreenShareState | null {
  const { enabled, expiresAt, reason, mode } = frame;
  if (enabled === true && typeof expiresAt === 'number') return { enabled, control: mode === 'control', expiresAt };
  if (enabled === false && typeof reason === 'string' && CLOSED_REASONS.includes(reason)) return { enabled, reason };
  return null;
}
