import { Component, computed, inject, input, signal } from '@angular/core';

import { type GatewayApp, GatewayConnections, type GatewayState } from '../../services/gateway-connections';
import { GatewayPairings, type GatewayPresence } from '../../services/gateway-pairings';
import { MICA_INSTALLERS } from '../../services/mica-installers';
import { type RemoteTarget, RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { StatusPanel } from './status-panel';

/** 已经记住配对码的目标，能让本人做什么；正在连接时什么都不用做。 */
const RESUME: Partial<Record<GatewayPresence, string>> = {
  replaced: 'shell.gateway.takeOver',
  elsewhere: 'shell.gateway.takeOver',
  unreachable: 'shell.gateway.retry',
  failed: 'shell.gateway.retry',
  rejected: 'shell.gateway.retry',
  disconnected: 'shell.gateway.connect'
};

/** 远程连接的统一入口（ADESK-US-220、ADESK-US-227）：下载 Mica、登记与配对、连接状态，以及打开 Mica 已授权的应用。 */
@Component({
  selector: 'app-gateway-panel',
  providers: [RemoteTargets],
  host: { class: 'panel', role: 'dialog', '[attr.aria-label]': "i18n.t('shell.gateway.name')" },
  styles: `
    :host {
      display: block;
      width: min(306px, calc(100vw - 24px));
    }
    form,
    .gateway-target {
      display: grid;
      gap: 8px;
    }
    input,
    select {
      width: 100%;
      height: 28px;
      padding: 0 8px;
      color: var(--txt);
      font: inherit;
      background: var(--field);
      border: 0.5px solid var(--field-border);
      border-radius: 7px;
    }
    label {
      font-size: 12px;
    }
    .btn {
      height: 28px;
      margin-block: 4px;
    }
    .gateway-app img {
      width: 28px;
      height: 28px;
      object-fit: contain;
    }
    .gateway-heading {
      margin: 0 0 8px;
    }
    .gateway-target {
      margin: 10px 0;
    }
    .slow {
      color: var(--blue);
    }
    .gateway-download {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 14px;
      font-size: 13px;
    }
    .gateway-download a {
      color: var(--txt);
      text-underline-offset: 3px;
    }
    .sub {
      margin: 4px 0 0;
      line-height: 1.45;
    }
  `,
  template: `
    <h4 class="gateway-heading">{{ i18n.t('shell.gateway.name') }}</h4>
    @for (item of connected(); track item.target.id) {
      <section class="gateway-target" [attr.aria-label]="item.target.name">
        <div class="row">
          <strong>{{ item.target.name }}</strong>
          <span
            class="tail"
            [attr.data-gateway-latency]="item.status.latency"
            [class.slow]="(item.status.latency ?? 0) >= 150"
          >
            @if (item.status.latency === null) {
              {{ i18n.t('shell.gateway.noLatency') }}
            } @else if (item.status.latency !== undefined) {
              {{ i18n.t('shell.gateway.latency', { ms: item.status.latency }) }}
            } @else {
              {{ i18n.t('shell.gateway.connected') }}
            }
          </span>
        </div>
        @if (apps() && item.target.capabilities.includes('screen')) {
          @for (app of item.status.apps; track app.id) {
            <button class="row gateway-app" (click)="openApp(item.target, app)" tabindex="0" type="button">
              @if (app.icon) {
                <img [src]="app.icon" alt="" />
              }
              <span class="nm">{{ app.name }}</span>
            </button>
          } @empty {
            <p class="sub">{{ i18n.t('shell.gateway.shareHint') }}</p>
          }
        }
        <button class="row" (click)="pairings.disconnect(item.target.address)" tabindex="0" type="button">
          {{ i18n.t('shell.gateway.disconnect') }}
        </button>
        @if (pairings.remembers(item.target.address)) {
          <button class="row" (click)="forget(item.target)" tabindex="0" type="button">
            {{ i18n.t('shell.gateway.forget') }}
          </button>
        }
      </section>
    }
    @for (item of remembered(); track item.target.id) {
      <section class="gateway-target" [attr.aria-label]="item.target.name">
        <strong>{{ item.target.name }}</strong>
        <p class="sub" role="status">{{ i18n.t('shell.gateway.state.' + item.presence) }}</p>
        @if (item.resume; as label) {
          <button class="row" (click)="pairings.connect(item.target.address)" tabindex="0" type="button">
            {{ i18n.t(label) }}
          </button>
        }
        <button class="row" (click)="forget(item.target)" tabindex="0" type="button">
          {{ i18n.t('shell.gateway.forget') }}
        </button>
      </section>
    }
    @if (available().length) {
      <form (submit)="$event.preventDefault(); connect(target.value, code)">
        <label for="gateway-target">{{ i18n.t('shell.gateway.target') }}</label>
        <select id="gateway-target" #target (change)="selected.set(target.value)" required tabindex="0">
          <option value="">{{ i18n.t('shell.gateway.select') }}</option>
          @for (item of available(); track item.id) {
            <option [selected]="item.id === choice()" [value]="item.id">{{ item.name }} · {{ item.address }}</option>
          }
        </select>
        <label for="gateway-code">{{ i18n.t('shell.gateway.code') }}</label>
        <input
          id="gateway-code"
          #code
          aria-describedby="gateway-code-hint"
          autocomplete="off"
          required
          tabindex="0"
          type="password"
        />
        <p class="sub" id="gateway-code-hint">{{ i18n.t('shell.gateway.codeHint') }}</p>
        @if (state(); as current) {
          <p role="status">{{ i18n.t('shell.gateway.state.' + current) }}</p>
        }
        <button class="btn pri" [disabled]="state() === 'connecting'" tabindex="0" type="submit">
          {{ i18n.t('shell.gateway.connect') }}
        </button>
      </form>
    } @else if (!connected().length && !remembered().length) {
      <p class="sub">{{ i18n.t('shell.gateway.empty') }}</p>
    }
    <div class="sep"></div>
    <div class="gateway-download">
      <strong>{{ i18n.t('shell.gateway.download') }}</strong>
      @for (item of installers; track item.arch) {
        <a
          #link
          [attr.aria-label]="i18n.t('shell.gateway.download') + ' · ' + i18n.t(item.label)"
          [href]="item.href"
          (keydown.space)="$event.preventDefault(); link.click()"
          rel="noopener noreferrer"
          tabindex="0"
          target="_blank"
          >{{ i18n.t(item.label) }}</a
        >
      }
    </div>
    <p class="sub">{{ i18n.t('shell.gateway.downloadHint') }}</p>
    <div class="sep"></div>
    <button class="row" (click)="openSettings('remote-targets')" tabindex="0" type="button">
      {{ i18n.t('shell.gateway.settings') }}
    </button>
  `
})
export class GatewayPanel extends StatusPanel {
  private readonly targets = inject(RemoteTargets);
  private readonly windows = inject(WindowManager);
  private readonly waiting = computed(() =>
    this.targetStatus()
      .filter(item => item.status?.state !== 'connected')
      .map(item => item.target)
  );
  private readonly targetStatus = computed(() => {
    const status = this.gateways.status();
    return this.targets
      .entries()
      .map(target => ({ target, status: status.find(item => item.address === target.address) }));
  });
  private readonly gateways = inject(GatewayConnections);
  protected readonly pairings = inject(GatewayPairings);
  protected readonly installers = [
    { arch: 'arm64', href: MICA_INSTALLERS.arm64, label: 'shell.gateway.apple' },
    { arch: 'x64', href: MICA_INSTALLERS.x64, label: 'shell.gateway.intel' }
  ] as const;
  protected readonly selected = signal('');
  protected readonly connected = computed(() =>
    this.targetStatus().flatMap(({ target, status }) => (status?.state === 'connected' ? [{ target, status }] : []))
  );
  /** 不用再输配对码：等它自动连上，或由本人决定怎么办。 */
  protected readonly remembered = computed(() =>
    this.waiting()
      .filter(target => this.pairings.remembers(target.address))
      .map(target => {
        const presence = this.pairings.presence(target.address);
        return { target, presence, resume: RESUME[presence] };
      })
  );
  protected readonly available = computed(() =>
    this.waiting().filter(target => !this.pairings.remembers(target.address))
  );
  /** 只有一个可选，或刚连过其中一个时，不用再选。 */
  protected readonly choice = computed(() => {
    const available = this.available();
    const tried = available.find(target => this.stateOf(target));
    return this.selected() || (tried ?? (available.length === 1 ? available[0] : undefined))?.id || '';
  });
  protected readonly state = computed(() => {
    const target = this.available().find(({ id }) => id === this.choice());
    return target && this.stateOf(target);
  });

  /** 在「远程窗口」里打开时，应用已经在窗口里列着，这里不再重复。 */
  readonly apps = input(true);

  protected connect(id: string, code: HTMLInputElement): void {
    const target = this.available().find(item => item.id === id);
    if (target && this.pairings.connect(target.address, code.value.trim())) code.value = '';
  }

  protected forget(target: RemoteTarget): void {
    this.pairings.forget(target.address);
    this.gateways.disconnectDesktop(target.address);
  }

  protected openApp(target: RemoteTarget, app: GatewayApp): void {
    this.popover.close(false, 'command');
    this.windows.open('remote-window', { remoteWindow: { targetId: target.id, bundleId: app.id, name: app.name } });
  }

  private stateOf(target: RemoteTarget): GatewayState | undefined {
    return this.gateways.status().find(({ address }) => address === target.address)?.state;
  }
}
