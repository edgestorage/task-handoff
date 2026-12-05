import { onBeforeUnmount, onMounted, shallowRef } from "vue";

export type DesktopUpdateChannel = "stable" | "beta" | "alpha";
export type DesktopUpdatePhase = "unsupported" | "idle" | "checking" | "available" | "downloading" | "downloaded" | "installing" | "up-to-date" | "error";
export type DesktopUpdateCapabilityReason = "development-build" | "windows-signing-required" | "appimage-required" | "unsupported-platform";

export type DesktopUpdateState = {
  phase: DesktopUpdatePhase;
  currentVersion: string;
  availableVersion?: string;
  channel: DesktopUpdateChannel;
  silentDownload: boolean;
  capabilities: {
    check: boolean;
    download: boolean;
    install: boolean;
    reasonCode?: DesktopUpdateCapabilityReason;
    /** Compatibility for v0.0.21 desktop shells. New UIs localize reasonCode. */
    reason?: string;
  };
  progress?: {
    percent: number;
    transferred: number;
    total: number;
    bytesPerSecond: number;
  };
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl: string;
  error?: {
    code: string;
    message: string;
  };
};

export type DesktopUpdateBridge = {
  getState: () => Promise<DesktopUpdateState | undefined>;
  check: () => Promise<DesktopUpdateState | undefined>;
  download: () => Promise<DesktopUpdateState | undefined>;
  install: () => Promise<DesktopUpdateState | undefined>;
  setChannel: (channel: DesktopUpdateChannel) => Promise<DesktopUpdateState | undefined>;
  setSilentDownload: (enabled: boolean) => Promise<DesktopUpdateState | undefined>;
  openReleasePage: () => Promise<void>;
  onStateChanged: (listener: (state: DesktopUpdateState) => void) => () => void;
};

type DesktopWindow = Window & {
  taskHandoffDesktop?: {
    desktopUpdates?: DesktopUpdateBridge;
  };
};

export function useDesktopUpdates(enabled = true) {
  const bridge = enabled ? (window as DesktopWindow).taskHandoffDesktop?.desktopUpdates : undefined;
  const state = shallowRef<DesktopUpdateState>();
  let unsubscribe: (() => void) | undefined;
  let generation = 0;

  async function run(action: () => Promise<DesktopUpdateState | undefined>) {
    const requested = ++generation;
    const result = await action();
    if (result && requested === generation) state.value = result;
  }

  onMounted(async () => {
    if (!bridge) return;
    unsubscribe = bridge.onStateChanged((next) => {
      generation++;
      state.value = next;
    });
    await run(() => bridge.getState()).catch(() => undefined);
  });

  onBeforeUnmount(() => {
    generation++;
    unsubscribe?.();
  });

  return {
    available: Boolean(bridge),
    state,
    check: () => bridge ? run(() => bridge.check()) : Promise.resolve(),
    download: () => bridge ? run(() => bridge.download()) : Promise.resolve(),
    install: () => bridge ? run(() => bridge.install()) : Promise.resolve(),
    setChannel: (channel: DesktopUpdateChannel) => bridge ? run(() => bridge.setChannel(channel)) : Promise.resolve(),
    setSilentDownload: (enabled: boolean) => bridge ? run(() => bridge.setSilentDownload(enabled)) : Promise.resolve(),
    openReleasePage: () => bridge?.openReleasePage() || Promise.resolve(),
  };
}
