const {
  isInstanceIdentityKey,
  isValidSimpleWindowIdentityKey,
  instanceIdentityKey,
  metadataForKey,
} = require("./control-plane-window-routes.cjs");

function identityKeyForMetadata(metadata) {
  if (!metadata) return "";
  if (typeof metadata.key === "string" && metadata.key) return metadata.key;
  if (metadata.kind === "instance-detail" && metadata.instanceId) return instanceIdentityKey(metadata.instanceId);
  return "";
}

function createControlPlaneWindowRegistry() {
  const metadataByWindow = new Map();
  const windowByIdentityKey = new Map();

  function usable(window) {
    return window && !window.isDestroyed?.();
  }

  function focus(window) {
    if (!usable(window)) return false;
    if (window.isMinimized?.()) window.restore();
    window.show();
    window.focus();
    return true;
  }

  function release(window) {
    const metadata = metadataByWindow.get(window);
    if (!metadata) return;
    metadataByWindow.delete(window);
    const key = identityKeyForMetadata(metadata);
    if (key && windowByIdentityKey.get(key) === window) {
      windowByIdentityKey.delete(key);
    }
  }

  function register(window, metadata) {
    if (!usable(window)) throw new Error("Cannot register a destroyed control plane window.");
    if (metadataByWindow.has(window)) throw new Error("Control plane window is already registered.");
    const key = identityKeyForMetadata(metadata);
    if (key) {
      const owner = windowByIdentityKey.get(key);
      if (usable(owner) && owner !== window) return { action: "focused", window: owner, focused: focus(owner) };
      if (owner) release(owner);
      windowByIdentityKey.set(key, window);
    }
    metadataByWindow.set(window, key ? { ...metadata, key } : metadata);
    window.once?.("closed", () => release(window));
    return { action: "registered", window };
  }

  function focusIdentity(key) {
    if (!isValidSimpleWindowIdentityKey(key)) return undefined;
    const window = windowByIdentityKey.get(key);
    if (!usable(window)) return undefined;
    return {
      action: "focused",
      key,
      ...(isInstanceIdentityKey(key) ? { instanceId: key.slice("instance:".length) } : {}),
      focused: focus(window),
      window,
    };
  }

  function switchIdentity(window, key) {
    if (!isValidSimpleWindowIdentityKey(key)) return { action: "error", code: "invalid-identity-key" };
    const current = metadataByWindow.get(window);
    const currentKey = identityKeyForMetadata(current);
    if (!current || !currentKey) return { action: "error", code: "not-simple-window" };
    if (currentKey === key) {
      return {
        action: "switched",
        key,
        ...(isInstanceIdentityKey(key) ? { instanceId: key.slice("instance:".length) } : {}),
      };
    }
    const owner = windowByIdentityKey.get(key);
    if (usable(owner) && owner !== window) {
      return {
        action: "focused",
        key,
        ...(isInstanceIdentityKey(key) ? { instanceId: key.slice("instance:".length) } : {}),
        focused: focus(owner),
      };
    }
    if (owner) release(owner);
    if (windowByIdentityKey.get(currentKey) === window) windowByIdentityKey.delete(currentKey);
    metadataByWindow.set(window, metadataForKey(key));
    windowByIdentityKey.set(key, window);
    return {
      action: "switched",
      key,
      ...(isInstanceIdentityKey(key) ? { instanceId: key.slice("instance:".length) } : {}),
    };
  }

  function switchInstance(window, instanceId) {
    const current = metadataByWindow.get(window);
    if (!current || !identityKeyForMetadata(current)) return { action: "error", code: "not-instance-window" };
    const key = instanceIdentityKey(instanceId);
    const result = switchIdentity(window, key);
    if (result.action === "focused") return { action: "focused", instanceId, focused: result.focused };
    if (result.action === "switched") return { action: "switched", instanceId };
    return { action: "error", code: "not-instance-window" };
  }

  return {
    closeAll() {
      for (const window of [...metadataByWindow.keys()]) {
        if (usable(window)) window.close();
      }
    },
    focusIdentity,
    focusInstance(instanceId) {
      const result = focusIdentity(instanceIdentityKey(instanceId));
      return result
        ? { action: "focused", instanceId, focused: result.focused, window: result.window }
        : undefined;
    },
    metadata: (window) => metadataByWindow.get(window),
    register,
    release,
    switchIdentity,
    switchInstance,
    windows: () => [...metadataByWindow.keys()].filter(usable),
  };
}

module.exports = { createControlPlaneWindowRegistry };
