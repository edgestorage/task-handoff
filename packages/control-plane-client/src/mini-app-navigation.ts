export const MINI_APP_NAVIGATION_CHANNEL = "task-handoff.mini-app-navigation";
export const MINI_APP_NAVIGATION_GUARD_VERSION = 1;

/**
 * Installs the Web iframe navigation guard before package scripts run.
 *
 * Browser sandboxing prevents top navigation and popups but cannot synchronously
 * cancel every location.href assignment. This guard is best-effort; Bridge data
 * is confined to a frame-owned MessagePort so navigation cannot transfer it to
 * the replacement document.
 */
export function createMiniAppNavigationGuardScript() {
  return `(() => {
  "use strict";
  if (window.parent === window) return;
  if (window.__taskHandoffMiniAppNavigationGuard) return;
  const channel = ${JSON.stringify(MINI_APP_NAVIGATION_CHANNEL)};
  const version = ${MINI_APP_NAVIGATION_GUARD_VERSION};
  const documentUrl = location.href;
  const report = (type, detail = {}) => {
    try {
      parent.postMessage({ channel, version, type, ...detail }, "*");
    } catch (_) {}
  };
  const navigationAllowed = (value) => {
    try {
      return ["blob:", "data:"].includes(new URL(String(value), documentUrl).protocol);
    } catch (_) {
      return false;
    }
  };
  const block = (type, value) => {
    report("blocked", { kind: type, url: String(value || "").slice(0, 2048) });
    return false;
  };
  const blockExternalAnchor = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    let anchor = null;
    for (const node of path) {
      if (node && typeof node.closest === "function") {
        anchor = node.closest("a[href]");
        if (anchor) break;
      }
    }
    const target = event.target;
    if (!anchor && target && typeof target.closest === "function") anchor = target.closest("a[href]");
    if (!anchor || navigationAllowed(anchor.href)) return;
    event.preventDefault();
    block("anchor", anchor.href);
  };
  const blockSubmit = (event) => {
    event.preventDefault();
    block("form", event.target && event.target.action);
  };
  const blockDynamicNavigationMetadata = (root) => {
    if (!root) return;
    const elements = [];
    if (root.nodeType === 1) elements.push(root);
    if (typeof root.querySelectorAll === "function") elements.push(...root.querySelectorAll("base, meta[http-equiv], link[rel]"));
    for (const element of elements) {
      const tag = String(element.tagName || "").toLowerCase();
      const httpEquiv = tag === "meta" ? String(element.getAttribute("http-equiv") || "").toLowerCase() : "";
      const rel = tag === "link" ? String(element.getAttribute("rel") || "").toLowerCase() : "";
      if (tag === "base" || httpEquiv === "refresh" || httpEquiv === "content-security-policy" || ["preconnect", "dns-prefetch", "prefetch", "preload", "modulepreload"].includes(rel)) {
        element.remove();
        block("metadata", tag === "link" ? element.href : element.outerHTML);
      }
    }
  };

  document.addEventListener("click", blockExternalAnchor, true);
  document.addEventListener("submit", blockSubmit, true);
  if (globalThis.HTMLFormElement?.prototype) {
    globalThis.HTMLFormElement.prototype.submit = function blockedMiniAppFormSubmit() {
      block("form", this.action);
    };
  }
  window.open = function blockedMiniAppPopup(value) {
    block("popup", value);
    return null;
  };

  const navigation = window.navigation;
  if (navigation && typeof navigation.addEventListener === "function") {
    navigation.addEventListener("navigate", (event) => {
      let destination;
      try { destination = event.destination; } catch (_) { return; }
      if (destination && destination.sameDocument) return;
      const targetUrl = destination && destination.url;
      if (navigationAllowed(targetUrl)) return;
      event.preventDefault();
      block("location", targetUrl);
    });
  }

  if (typeof globalThis.MutationObserver === "function" && document.documentElement) {
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes || []) blockDynamicNavigationMetadata(node);
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  window.addEventListener("pagehide", () => report("departed", { url: location.href.slice(0, 2048) }), true);
  Object.defineProperty(window, "__taskHandoffMiniAppNavigationGuard", {
    value: Object.freeze({ channel, version }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
})();`;
}
