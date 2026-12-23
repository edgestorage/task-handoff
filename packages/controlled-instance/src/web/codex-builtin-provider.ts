export type CodexBuiltinProviderRuntimeState = {
  enabled: boolean;
  desiredEnabled: boolean;
  restartRequired: boolean;
};

export type CodexBuiltinProviderRuntimeOptions = {
  initialEnabled: boolean;
  hasActiveSharedProcess: () => boolean;
  isIdle: () => boolean;
  applyConfig: (enabled: boolean) => void;
  setRuntimeEnvironment: (enabled: boolean, options: { preserveActive: boolean }) => void;
  stopSharedProcess: () => Promise<void>;
  cancelPendingLogin?: () => Promise<void> | void;
  onCancelPendingLoginError?: (error: unknown) => void;
};

function restartBusyError() {
  return Object.assign(
    new Error("Codex shared process still has running sessions. Wait until they are idle before applying the restart."),
    { code: "CODEX_BUILTIN_PROVIDER_RESTART_BUSY", statusCode: 409 },
  );
}

export class CodexBuiltinProviderRuntime {
  private readonly options: CodexBuiltinProviderRuntimeOptions;
  private enabled: boolean;
  private desiredEnabled: boolean;
  private restartRequired = false;

  constructor(options: CodexBuiltinProviderRuntimeOptions) {
    this.options = options;
    this.enabled = options.initialEnabled;
    this.desiredEnabled = options.initialEnabled;
  }

  state(): CodexBuiltinProviderRuntimeState {
    return {
      enabled: this.enabled,
      desiredEnabled: this.desiredEnabled,
      restartRequired: this.restartRequired,
    };
  }

  async updateDesired(enabled: boolean): Promise<CodexBuiltinProviderRuntimeState> {
    if (!enabled) {
      if (!this.enabled && !this.desiredEnabled && !this.restartRequired) return this.state();
      this.options.applyConfig(false);
      this.options.setRuntimeEnvironment(false, { preserveActive: true });
      this.enabled = false;
      this.desiredEnabled = false;
      this.restartRequired = false;
      if (this.options.cancelPendingLogin) {
        try {
          await this.options.cancelPendingLogin();
        } catch (error) {
          this.options.onCancelPendingLoginError?.(error);
        }
      }
      return this.state();
    }

    if (this.enabled) {
      this.desiredEnabled = true;
      this.restartRequired = false;
      return this.state();
    }
    if (this.restartRequired && this.desiredEnabled) return this.state();

    if (this.options.hasActiveSharedProcess()) {
      this.desiredEnabled = true;
      this.restartRequired = true;
      return this.state();
    }

    this.options.applyConfig(true);
    this.options.setRuntimeEnvironment(true, { preserveActive: true });
    this.enabled = true;
    this.desiredEnabled = true;
    this.restartRequired = false;
    return this.state();
  }

  async applyPendingRestart(): Promise<CodexBuiltinProviderRuntimeState> {
    if (!this.restartRequired) return this.state();
    if (!this.options.isIdle()) throw restartBusyError();
    await this.options.stopSharedProcess();
    this.options.applyConfig(true);
    this.options.setRuntimeEnvironment(true, { preserveActive: true });
    this.enabled = true;
    this.desiredEnabled = true;
    this.restartRequired = false;
    return this.state();
  }
}
