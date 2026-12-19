import {
  INSTANCE_DETAIL_ROUTE_PREFIX,
  instanceIdentityKey,
  isInstanceIdentityKey,
  parseSimpleWindowRoute,
  simpleWindowPath,
  simpleWindowUrl,
  type SimpleWindowIdentityKey,
} from "../simple-window/simpleWindowIdentity.ts";

export { INSTANCE_DETAIL_ROUTE_PREFIX, simpleWindowPath, simpleWindowUrl };

export type InstanceDetailRoute = {
  instanceId: string;
};

export function buildInstanceDetailPath(instanceId: string) {
  const normalized = instanceId.trim();
  if (!normalized) throw new Error("Instance id is required.");
  return simpleWindowPath(instanceIdentityKey(normalized));
}

export function parseInstanceDetailRoute(location: Pick<Location, "pathname" | "search" | "hash">): InstanceDetailRoute | undefined {
  const route = parseSimpleWindowRoute(location);
  if (!route || !isInstanceIdentityKey(route.key)) return undefined;
  return { instanceId: route.instanceId };
}

export type InstanceWindowResult = {
  ok: boolean;
  action?: "opened" | "focused" | "switched" | "error";
  code?: string;
  instanceId?: string;
};

export type SimpleWindowResult = {
  ok: boolean;
  action?: "opened" | "focused" | "switched" | "error";
  code?: string;
  key?: string;
  instanceId?: string;
};

type DesktopBridge = {
  openInstanceDetailWindow?: (instanceId: string) => Promise<InstanceWindowResult>;
  switchInstanceDetailWindow?: (instanceId: string) => Promise<InstanceWindowResult>;
  openSimpleWindow?: (key: string) => Promise<SimpleWindowResult>;
  switchSimpleWindow?: (key: string) => Promise<SimpleWindowResult>;
};

export function instanceDetailUrl(instanceId: string, origin = window.location.origin) {
  return new URL(buildInstanceDetailPath(instanceId), origin).toString();
}

export async function openInstanceDetailWindow(instanceId: string): Promise<InstanceWindowResult> {
  const bridge = (window as Window & { taskHandoffDesktop?: DesktopBridge }).taskHandoffDesktop;
  if (bridge?.openInstanceDetailWindow) {
    try {
      return await bridge.openInstanceDetailWindow(instanceId);
    } catch {
      return { ok: false, action: "error", code: "desktop-ipc-failed", instanceId };
    }
  }
  const opened = window.open(instanceDetailUrl(instanceId), "_blank", "popup,width=1280,height=820");
  if (!opened) return { ok: false, action: "error", code: "popup-blocked", instanceId };
  opened.opener = null;
  return { ok: true, action: "opened", instanceId };
}

export async function switchDesktopInstanceDetailWindow(instanceId: string): Promise<InstanceWindowResult | undefined> {
  const bridge = (window as Window & { taskHandoffDesktop?: DesktopBridge }).taskHandoffDesktop;
  return bridge?.switchInstanceDetailWindow?.(instanceId);
}

export async function openSimpleWindow(key: SimpleWindowIdentityKey): Promise<SimpleWindowResult> {
  const bridge = (window as Window & { taskHandoffDesktop?: DesktopBridge }).taskHandoffDesktop;
  if (bridge?.openSimpleWindow) {
    try {
      return await bridge.openSimpleWindow(key);
    } catch {
      return { ok: false, action: "error", code: "desktop-ipc-failed", key };
    }
  }
  if (isInstanceIdentityKey(key) && bridge?.openInstanceDetailWindow) {
    const instanceId = key.slice("instance:".length);
    try {
      const result = await bridge.openInstanceDetailWindow(instanceId);
      return { ...result, key };
    } catch {
      return { ok: false, action: "error", code: "desktop-ipc-failed", key };
    }
  }
  const opened = window.open(simpleWindowUrl(key), "_blank", "popup,width=1280,height=820");
  if (!opened) return { ok: false, action: "error", code: "popup-blocked", key };
  opened.opener = null;
  return { ok: true, action: "opened", key };
}

export async function switchDesktopSimpleWindow(key: SimpleWindowIdentityKey): Promise<SimpleWindowResult | undefined> {
  const bridge = (window as Window & { taskHandoffDesktop?: DesktopBridge }).taskHandoffDesktop;
  if (bridge?.switchSimpleWindow) {
    try {
      return await bridge.switchSimpleWindow(key);
    } catch {
      return { ok: false, action: "error", code: "desktop-ipc-failed", key };
    }
  }
  if (isInstanceIdentityKey(key) && bridge?.switchInstanceDetailWindow) {
    try {
      const result = await bridge.switchInstanceDetailWindow(key.slice("instance:".length));
      return result ? { ...result, key } : undefined;
    } catch {
      return { ok: false, action: "error", code: "desktop-ipc-failed", key };
    }
  }
  return undefined;
}
