import type { KubernetesAdmission } from './admission.ts';
import { KubernetesBootstrapSupervisor } from './bootstrap.ts';

type AccessOptions = {
  admission: 'standard' | Pick<KubernetesAdmission, 'start' | 'valid' | 'stop'>;
  enabled(): boolean;
  ready(): boolean;
  verifyAccess(): Promise<unknown>;
  verifyFilesystem(): void;
  changed(): void;
  failed(reason: 'admission' | 'preflight'): void;
};

export class KubernetesRuntimeAccess {
  private readonly options: AccessOptions;
  private preflight?: KubernetesBootstrapSupervisor;
  private verified = false;

  constructor(options: AccessOptions) { this.options = options; }

  private admitted() {
    const { admission } = this.options;
    return admission === 'standard' || admission.valid();
  }

  allowed() { return this.verified && this.options.enabled() && this.admitted(); }
  canRun() { return this.allowed() && this.options.ready(); }

  start() {
    const options = this.options;
    if (!options.enabled()) return;
    const onAdmission = (valid: boolean) => {
      void this.preflight?.stop();
      this.verified = false;
      options.changed();
      if (!valid) {
        options.failed('admission');
        return;
      }
      const check = new KubernetesBootstrapSupervisor({
        verify: async () => {
          await options.verifyAccess();
          if (this.preflight === check && this.admitted()) options.verifyFilesystem();
        },
        ready: () => {
          this.verified = this.admitted();
          options.changed();
        },
        failed: () => options.failed('preflight'),
      });
      this.preflight = check;
      check.start();
    };
    if (options.admission === 'standard') onAdmission(true);
    else options.admission.start(onAdmission);
  }

  async stop() {
    if (this.options.admission !== 'standard') this.options.admission.stop();
    this.verified = false;
    const check = this.preflight;
    this.preflight = undefined;
    await check?.stop();
  }
}

export function kubernetesOperations(access?: KubernetesRuntimeAccess) {
  const run = access?.canRun() ?? false;
  const manage = Boolean(access);
  return { create: run, start: run, restart: run, upgrade: run, stop: manage, delete: manage, proxy: manage, metrics: false };
}

export function syncKubernetesAccess(access: KubernetesRuntimeAccess, previous: string,
  record: (status: 'online' | 'degraded') => void, capabilitiesChanged: () => void) {
  const status = access.canRun() ? 'online' : 'degraded';
  if (previous === status) return;
  record(status);
  if (status === 'online' || previous === 'online') capabilitiesChanged();
}
