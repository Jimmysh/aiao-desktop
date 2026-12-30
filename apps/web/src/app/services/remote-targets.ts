import { computed, effect, inject, Injectable, untracked } from '@angular/core';
import { Preferences } from '../data/preferences';
import { CODING } from '../features';

export const TARGET_CAPABILITIES = ['coding', 'terminal', 'overlay', 'files', 'screen'] as const;
export type TargetCapability = (typeof TARGET_CAPABILITIES)[number];
/** Claude 编码暂停时用不上的能力（ADESK-US-226）：以前授权过的留着，不再列出。 */
const CODING_CAPABILITIES: readonly TargetCapability[] = ['coding', 'overlay'];
export const OFFERED_CAPABILITIES = TARGET_CAPABILITIES.filter(item => CODING || !CODING_CAPABILITIES.includes(item));
export interface RemoteTarget {
  readonly id: string;
  readonly name: string;
  readonly system: string;
  readonly address: string;
  readonly capabilities: readonly TargetCapability[];
}
interface Registration {
  [field: string]: unknown;
  name: string;
  system: string;
  address: string;
  capabilities: readonly string[];
  authorized: boolean;
}
/** 登记在本地库里的样子：能力可能来自更新的版本，这里不一定认识。 */
interface StoredTarget extends Omit<RemoteTarget, 'capabilities'> {
  readonly capabilities: readonly string[];
}
const capability = (value: unknown): value is TargetCapability => TARGET_CAPABILITIES.some(item => item === value);
const label = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** 只接受已规范化的 HTTP(S) 回环来源，不把局域网地址当成本机。 */
export function isLoopbackGatewayOrigin(origin: string): boolean {
  const url = URL.parse(origin);
  return (
    !!url && url.origin === origin && ['http:', 'https:'].includes(url.protocol) && loopbackHosts.has(url.hostname)
  );
}

function gatewayOrigin(address: string): string {
  const url = URL.parse(address);
  if (!url || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('address');
  const local = loopbackHosts.has(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('address');
  return url.origin;
}

function stored(value: unknown): value is StoredTarget {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<StoredTarget>;
  return (
    label(row.id) &&
    label(row.name) &&
    label(row.system) &&
    typeof row.address === 'string' &&
    row.address === gatewayOrigin(row.address) &&
    Array.isArray(row.capabilities) &&
    row.capabilities.length > 0 &&
    row.capabilities.every(label)
  );
}

function storedTargets(value: unknown): readonly StoredTarget[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(stored)) throw new Error('corrupt');
  return value;
}

/** 不认识的能力只是不能用，不影响这个目标的其他能力，更不影响别的目标。 */
const known = (target: StoredTarget): RemoteTarget => ({
  ...target,
  capabilities: target.capabilities.filter(capability)
});

/** 从用户确认的输入生成唯一登记记录；已有的记录原样保留。 */
export function registerTarget(existing: unknown, submission: Registration): readonly StoredTarget[] {
  const rows = storedTargets(existing);
  const { name, system, capabilities, authorized } = submission;
  if (!authorized || !label(name) || !label(system) || !capabilities.length || !capabilities.every(capability))
    throw new Error('invalid');
  const address = gatewayOrigin(submission.address.trim());
  if (rows.some(target => target.address === address)) throw new Error('duplicate');
  return [
    ...rows,
    {
      id: crypto.randomUUID(),
      name: name.trim(),
      system: system.trim(),
      address,
      capabilities: [...new Set(capabilities)]
    }
  ];
}

/** 给登记过的目标补选能力；已有的授权（包括这里不认识的）原样留着。 */
export function grantCapabilities(
  existing: unknown,
  id: string,
  added: readonly string[],
  authorized: boolean
): readonly StoredTarget[] {
  const rows = storedTargets(existing);
  if (!authorized || !added.length || !added.every(capability) || !rows.some(target => target.id === id))
    throw new Error('invalid');
  return rows.map(target =>
    target.id === id ? { ...target, capabilities: [...new Set([...target.capabilities, ...added])] } : target
  );
}

const key = 'remote.targets.v1';
const present = (value: unknown): value is unknown => value !== undefined;

@Injectable()
export class RemoteTargets {
  private readonly preferences = inject(Preferences);
  /* 单独一层：任何偏好变动都会重算它，但内容没变时返回同一个数组，`entries` 就不会跟着换新。 */
  private readonly stored = computed(() => storedTargets(this.preferences.get(key, present)));
  readonly entries = computed(() => this.stored().map(known));

  register(submission: Registration): Promise<void> {
    return this.preferences.update(key, present, previous => registerTarget(previous, submission));
  }

  grant(id: string, added: readonly string[], authorized: boolean): Promise<void> {
    return this.preferences.update(key, present, previous => grantCapabilities(previous, id, added, authorized));
  }

  /** 只删除确认时的登记，保留其他标签页后来登记的同名或同地址目标。 */
  remove(id: string): Promise<void> {
    return this.preferences.update(key, present, previous =>
      storedTargets(previous).filter(target => target.id !== id)
    );
  }

  /** 在面板或应用的注入上下文中监听登记，其他标签页删除时也结束对应会话。 */
  onRemoved(current: () => string | null | undefined, reset: (id: string) => void): void {
    effect(() => {
      const id = current();
      if (id && !this.entries().some(target => target.id === id)) untracked(() => reset(id));
    });
  }
}
