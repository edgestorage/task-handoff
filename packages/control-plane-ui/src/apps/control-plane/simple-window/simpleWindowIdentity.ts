export type WorkbenchView = "instance" | "board" | "ai" | "story" | "agent";

export type SimpleWindowIdentityKey = `instance:${string}` | "home" | "story" | "board" | "ai" | "agent";

export type SimpleWindowRoute = {
  key: SimpleWindowIdentityKey;
  view: WorkbenchView;
  instanceId: string;
};

export const INSTANCE_DETAIL_ROUTE_PREFIX = "/instance-detail/";

export const SIMPLE_WINDOW_VIEW_PATHS: Readonly<Record<Exclude<SimpleWindowIdentityKey, `instance:${string}`>, string>> = Object.freeze({
  home: "/home-window",
  story: "/story-window",
  board: "/board-window",
  ai: "/ai-window",
  agent: "/agent-window",
});

const staticKeyByPath = new Map<string, Exclude<SimpleWindowIdentityKey, `instance:${string}`>>(
  Object.entries(SIMPLE_WINDOW_VIEW_PATHS).map(([key, routePath]) => [routePath, key as Exclude<SimpleWindowIdentityKey, `instance:${string}`>]),
);

function isValidInstanceId(instanceId: string) {
  return Boolean(instanceId) && instanceId === instanceId.trim() && !instanceId.includes("/") && !/[\u0000-\u001f\u007f]/.test(instanceId);
}

export function instanceIdentityKey(instanceId: string): `instance:${string}` {
  const normalized = instanceId.trim();
  if (!isValidInstanceId(normalized)) throw new Error("Instance id is invalid.");
  return `instance:${normalized}`;
}

export function isInstanceIdentityKey(key: string): key is `instance:${string}` {
  return key.startsWith("instance:") && isValidInstanceId(key.slice("instance:".length));
}

export function isSimpleWindowIdentityKey(key: string): key is SimpleWindowIdentityKey {
  return isInstanceIdentityKey(key) || Object.prototype.hasOwnProperty.call(SIMPLE_WINDOW_VIEW_PATHS, key);
}

export function parseSimpleWindowIdentityKey(value: string | null | undefined): SimpleWindowIdentityKey | undefined {
  const key = String(value || "").trim();
  if (!key) return undefined;
  if (Object.prototype.hasOwnProperty.call(SIMPLE_WINDOW_VIEW_PATHS, key)) return key as SimpleWindowIdentityKey;
  if (!isInstanceIdentityKey(key)) return undefined;
  const instanceId = key.slice("instance:".length).trim();
  if (!isValidInstanceId(instanceId)) return undefined;
  return `instance:${instanceId}`;
}

export function instanceIdForIdentityKey(key: SimpleWindowIdentityKey | ""): string {
  return isInstanceIdentityKey(key) ? key.slice("instance:".length) : "";
}

export function viewForIdentityKey(key: SimpleWindowIdentityKey): WorkbenchView {
  if (isInstanceIdentityKey(key) || key === "home") return "instance";
  return key;
}

export function identityKeyForView(view: WorkbenchView, instanceId = ""): SimpleWindowIdentityKey {
  if (view !== "instance") return view;
  const normalized = instanceId.trim();
  return normalized ? instanceIdentityKey(normalized) : "home";
}

export function simpleWindowPath(key: SimpleWindowIdentityKey): string {
  if (isInstanceIdentityKey(key)) {
    return `${INSTANCE_DETAIL_ROUTE_PREFIX}${encodeURIComponent(key.slice("instance:".length))}`;
  }
  return SIMPLE_WINDOW_VIEW_PATHS[key];
}

export function simpleWindowUrl(key: SimpleWindowIdentityKey, origin = window.location.origin) {
  return new URL(simpleWindowPath(key), origin).toString();
}

export function parseSimpleWindowRoute(location: Pick<Location, "pathname" | "search" | "hash">): SimpleWindowRoute | undefined {
  if (location.search || location.hash) return undefined;
  const staticKey = staticKeyByPath.get(location.pathname);
  if (staticKey) return { key: staticKey, view: viewForIdentityKey(staticKey), instanceId: "" };
  if (!location.pathname.startsWith(INSTANCE_DETAIL_ROUTE_PREFIX)) return undefined;
  const encodedId = location.pathname.slice(INSTANCE_DETAIL_ROUTE_PREFIX.length);
  if (!encodedId || encodedId.includes("/")) return undefined;
  try {
    const instanceId = decodeURIComponent(encodedId);
    if (!isValidInstanceId(instanceId)) return undefined;
    return { key: instanceIdentityKey(instanceId), view: "instance", instanceId };
  } catch {
    return undefined;
  }
}

export function isSimpleWindowLocation(location: Pick<Location, "pathname">): boolean {
  return location.pathname.startsWith(INSTANCE_DETAIL_ROUTE_PREFIX) || staticKeyByPath.has(location.pathname);
}
