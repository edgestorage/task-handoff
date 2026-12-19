const INSTANCE_DETAIL_ROUTE_PREFIX = "/instance-detail/";
const INSTANCE_IDENTITY_PREFIX = "instance:";

const SIMPLE_WINDOW_PATHS = Object.freeze({
  home: "/home-window",
  story: "/story-window",
  board: "/board-window",
  ai: "/ai-window",
  agent: "/agent-window",
});

const STATIC_KEY_BY_PATH = new Map(Object.entries(SIMPLE_WINDOW_PATHS).map(([key, routePath]) => [routePath, key]));
const INVALID_INSTANCE_ID_PATTERN = /[\u0000-\u001f\u007f]/;

function isValidInstanceId(instanceId) {
  return typeof instanceId === "string"
    && Boolean(instanceId)
    && instanceId === instanceId.trim()
    && !instanceId.includes("/")
    && !INVALID_INSTANCE_ID_PATTERN.test(instanceId);
}

function isStaticSimpleWindowKey(key) {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(SIMPLE_WINDOW_PATHS, key);
}

function isInstanceIdentityKey(key) {
  return typeof key === "string"
    && key.startsWith(INSTANCE_IDENTITY_PREFIX)
    && isValidInstanceId(key.slice(INSTANCE_IDENTITY_PREFIX.length));
}

function instanceIdentityKey(instanceId) {
  const normalized = String(instanceId || "").trim();
  if (!isValidInstanceId(normalized)) throw new Error("Instance id is invalid.");
  return `${INSTANCE_IDENTITY_PREFIX}${normalized}`;
}

function isValidSimpleWindowIdentityKey(key) {
  if (isStaticSimpleWindowKey(key)) return true;
  return isInstanceIdentityKey(key);
}

function simpleWindowPathForKey(key) {
  if (isInstanceIdentityKey(key)) {
    const instanceId = key.slice(INSTANCE_IDENTITY_PREFIX.length).trim();
    if (!isValidInstanceId(instanceId)) throw new Error("Instance window identity is invalid.");
    return `${INSTANCE_DETAIL_ROUTE_PREFIX}${encodeURIComponent(instanceId)}`;
  }
  if (isStaticSimpleWindowKey(key)) return SIMPLE_WINDOW_PATHS[key];
  throw new Error("Approved simple window identity is required.");
}

function identityKeyFromPathname(pathname) {
  if (typeof pathname !== "string") return undefined;
  const staticKey = STATIC_KEY_BY_PATH.get(pathname);
  if (staticKey) return staticKey;
  if (!pathname.startsWith(INSTANCE_DETAIL_ROUTE_PREFIX)) return undefined;
  const encodedId = pathname.slice(INSTANCE_DETAIL_ROUTE_PREFIX.length);
  if (!encodedId || encodedId.includes("/")) return undefined;
  try {
    const instanceId = decodeURIComponent(encodedId);
    if (!isValidInstanceId(instanceId)) return undefined;
    return instanceIdentityKey(instanceId);
  } catch {
    return undefined;
  }
}

function metadataForKey(key) {
  if (isInstanceIdentityKey(key)) {
    return { kind: "instance-detail", key, instanceId: key.slice(INSTANCE_IDENTITY_PREFIX.length) };
  }
  return { kind: "simple-window", key };
}

module.exports = {
  INSTANCE_DETAIL_ROUTE_PREFIX,
  SIMPLE_WINDOW_PATHS,
  identityKeyFromPathname,
  instanceIdentityKey,
  isInstanceIdentityKey,
  isValidSimpleWindowIdentityKey,
  metadataForKey,
  simpleWindowPathForKey,
};
