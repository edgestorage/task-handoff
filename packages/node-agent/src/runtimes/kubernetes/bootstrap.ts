/** Retry failed image/artifact verification without blocking stop/delete rescue. */
export class KubernetesBootstrapSupervisor {
  private stopped = false;
  private active?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private readonly options: { verify(): Promise<unknown>; ready(): void; failed(): void; retryMs?: number };
  constructor(options: KubernetesBootstrapSupervisor["options"]) { this.options = options; }
  start() {
    if (this.stopped || this.active || this.timer) return;
    this.active = (async () => {
      try {
        await this.options.verify();
        if (!this.stopped) this.options.ready();
      } catch {
        if (this.stopped) return;
        this.options.failed();
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.start();
        }, Math.min(30_000, (this.options.retryMs ?? 1_000) * 2 ** Math.min(this.attempts++, 5)));
        this.timer.unref?.();
      }
    })().finally(() => { this.active = undefined; });
  }
  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.active;
  }
}
