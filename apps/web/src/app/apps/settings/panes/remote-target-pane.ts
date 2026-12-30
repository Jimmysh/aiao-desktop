import { afterNextRender, Component, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { Button } from '@ui-sdk/angular/button';

import { CODING } from '../../../features';
import { useCodingI18n } from '../../../i18n/coding-catalog';
import { useTargetCatalog } from '../../../i18n/targets-catalog';
import { RemoteVolumes } from '../../../remote-folders/remote-volumes';
import { CladuePairing } from '../../../services/cladue-pairing';
import { DesktopWindow } from '../../../services/desktop-window';
import { GatewayPairings } from '../../../services/gateway-pairings';
import {
  isLoopbackGatewayOrigin,
  OFFERED_CAPABILITIES,
  type RemoteTarget,
  RemoteTargets,
  type TargetCapability
} from '../../../services/remote-targets';
import { WindowManager } from '../../../services/window-manager';
import { Icon } from '../../../shared/icon';
import { CODING_SESSION } from '../../coding/coding-session';

type RowAction = 'pair' | 'grant' | 'delete';

@Component({
  selector: 'app-remote-target-pane',
  imports: [Button, Icon],
  providers: [RemoteTargets, CladuePairing],
  templateUrl: './remote-target-pane.html',
  styleUrl: './remote-target-pane.scss'
})
export class RemoteTargetPane {
  private readonly injector = inject(Injector);
  private readonly windows = inject(WindowManager);
  private readonly win = inject(DesktopWindow);
  private readonly targetName = viewChild<ElementRef<HTMLInputElement>>('targetName');
  private readonly pairCode = viewChild<ElementRef<HTMLInputElement>>('pairCode');
  private readonly cancelDelete = viewChild<ElementRef<HTMLButtonElement>>('cancelDelete');
  private readonly grantForm = viewChild<ElementRef<HTMLFormElement>>('grantForm');
  private readonly addButton = viewChild<ElementRef<HTMLButtonElement>>('addButton');
  private readonly pairing = inject(CladuePairing);
  private readonly gateways = inject(GatewayPairings);
  /** 打开这一行表单的按钮，取消时焦点回到它。 */
  private trigger?: HTMLButtonElement;

  protected readonly i18n = useTargetCatalog();
  protected readonly coding = useCodingI18n();
  protected readonly chat = inject(CODING_SESSION);
  protected readonly registry = inject(RemoteTargets);
  protected readonly volumes = inject(RemoteVolumes);
  protected readonly capKeys = {
    coding: 'targets.coding',
    terminal: 'targets.terminal',
    overlay: 'targets.overlay',
    files: 'targets.files',
    screen: 'targets.screen'
  };
  protected readonly capabilities = OFFERED_CAPABILITIES;
  protected readonly adding = signal(false);
  protected readonly action = signal<{ id: string; kind: RowAction } | null>(null);
  protected readonly removing = signal(false);
  protected readonly deleteFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly grantError = signal('');

  /** cladue 用自己的会话连接；它暂停时，状态以顶栏「网关」为准。 */
  protected connected(target: RemoteTarget): boolean {
    if (CODING) return target.id === this.chat.targetId() && this.chat.ready();
    return this.gateways.presence(target.address) === 'connected';
  }

  protected statusText(target: RemoteTarget): string {
    if (this.connected(target)) return this.coding.t('apps.coding.connected');
    if (!CODING) return this.i18n.t(`shell.gateway.state.${this.gateways.presence(target.address)}`);
    return this.coding.t(`apps.coding.${target.id === this.chat.targetId() ? this.chat.status() : 'disconnected'}`);
  }

  protected pairable(target: RemoteTarget): boolean {
    return CODING && target.capabilities.includes('coding');
  }

  /** 授权过、现在能用的能力。 */
  protected offered(target: RemoteTarget): readonly TargetCapability[] {
    return this.capabilities.filter(cap => target.capabilities.includes(cap));
  }

  protected missing(target: RemoteTarget): readonly TargetCapability[] {
    return this.capabilities.filter(cap => !target.capabilities.includes(cap));
  }

  /** 以前授权过编码，现在用不上。 */
  protected paused(target: RemoteTarget): boolean {
    return target.capabilities.length > this.offered(target).length;
  }

  protected toggleRegistration(): void {
    if (this.saving() || this.removing()) return;
    this.action.set(null);
    this.error.set('');
    this.adding.update(open => !open);
    this.focusAfterRender(this.adding() ? this.targetName : this.addButton);
  }

  protected toggleAction(id: string, kind: RowAction, trigger: HTMLButtonElement): void {
    if (this.removing()) return;
    const action = this.action();
    this.deleteFailed.set(false);
    this.grantError.set('');
    if (action?.id === id && action.kind === kind) {
      this.action.set(null);
      trigger.focus();
      return;
    }
    this.trigger = trigger;
    this.action.set({ id, kind });
    this.focusAfterRender(
      kind === 'pair' ? this.pairCode
      : kind === 'delete' ? this.cancelDelete
      : this.grantForm
    );
  }

  protected cancelGrant(): void {
    this.action.set(null);
    this.trigger?.focus();
  }

  protected async grant(target: RemoteTarget, form: HTMLFormElement): Promise<void> {
    if (this.saving() || this.removing()) return;
    this.saving.set(true);
    this.grantError.set('');
    const data = new FormData(form);
    try {
      await this.registry.grant(target.id, data.getAll('cap').map(String), data.has('authorized'));
      this.action.set(null);
      this.focusAfterRender(this.addButton);
    } catch (error) {
      const invalid = error instanceof Error && error.message === 'invalid';
      this.grantError.set(invalid ? 'targets.grantInvalid' : 'targets.saveError');
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove(target: RemoteTarget): Promise<void> {
    if (this.removing()) return;
    this.removing.set(true);
    this.deleteFailed.set(false);
    try {
      if (isLoopbackGatewayOrigin(target.address))
        await this.pairing.clear({ targetId: target.id, origin: target.address });
      await this.registry.remove(target.id);
      this.chat.targetRemoved(target.id);
      this.action.set(null);
      this.focusAfterRender(this.addButton);
    } catch {
      this.deleteFailed.set(true);
      this.focusAfterRender(this.cancelDelete);
    } finally {
      this.removing.set(false);
    }
  }

  protected connect(id: string, input: HTMLInputElement): void {
    if (!this.chat.canSwitchSession() || this.chat.status() === 'connecting') return;
    const code = input.value.trim();
    if (!code) return;
    input.value = '';
    this.chat.attachPairing(this.pairing);
    void this.chat.connectTarget(this.registry, id, code);
  }

  protected disconnect(): void {
    this.action.set(null);
    this.chat.disconnectAndForget();
  }

  protected async register(form: HTMLFormElement): Promise<void> {
    if (this.saving() || this.removing()) return;
    this.saving.set(true);
    this.error.set('');
    const data = new FormData(form);
    try {
      await this.registry.register({
        name: String(data.get('name')),
        system: String(data.get('system')),
        address: String(data.get('address')),
        capabilities: data.getAll('cap').map(String),
        authorized: data.has('authorized')
      });
      this.adding.set(false);
      this.focusAfterRender(this.addButton);
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      const keys: Record<string, string> = {
        address: 'targets.addressError',
        invalid: 'targets.invalid',
        duplicate: 'targets.duplicate'
      };
      this.error.set(keys[reason] ?? 'targets.saveError');
    } finally {
      this.saving.set(false);
    }
  }

  private focusAfterRender(ref: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(
      () => {
        /* 从 Finder 来登记的，登记好就回到 Finder 了，不把焦点抢回来。 */
        if (this.windows.focused() !== this.win) return;
        const element = ref()?.nativeElement;
        (element instanceof HTMLFormElement ? element.querySelector('input') : element)?.focus();
      },
      { injector: this.injector }
    );
  }
}
