const WEB_PROTOCOLS = new Set(["http:", "https:"]);
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function parseUrl(value) {
  try {
    return new URL(String(value || ""));
  } catch {
    return undefined;
  }
}

function isAllowedControlPlaneNavigation(targetUrl, trustedOrigin) {
  if (String(targetUrl || "") === "about:blank") return true;
  const target = parseUrl(targetUrl);
  const trusted = parseUrl(trustedOrigin);
  if (!target || !trusted || !WEB_PROTOCOLS.has(target.protocol) || !WEB_PROTOCOLS.has(trusted.protocol)) return false;
  return target.origin === trusted.origin;
}

function isAllowedEmbeddedBrowserUrl(targetUrl) {
  if (String(targetUrl || "") === "about:blank") return true;
  const target = parseUrl(targetUrl);
  return Boolean(target && WEB_PROTOCOLS.has(target.protocol));
}

function isAllowedEmbeddedBrowserFrameUrl(targetUrl) {
  if (isAllowedEmbeddedBrowserUrl(targetUrl)) return true;
  const target = parseUrl(targetUrl);
  if (!target) return false;
  if (target.protocol === "about:") return target.href === "about:srcdoc" || target.href === "about://srcdoc";
  if (target.protocol !== "blob:") return false;
  // Blob documents inherit their creator's origin. Challenge widgets such as
  // Cloudflare Turnstile run in HTTP(S)-origin blobs; opaque blobs stay blocked.
  return target.origin.startsWith("http:") || target.origin.startsWith("https:");
}

const MINI_APP_RUNTIME_PATH = /^\/api\/mini-app-runtime\/([A-Za-z0-9_-]{43})\/(.+)$/;

function miniAppRuntimeDocument(targetUrl, trustedOrigin) {
  const target = parseUrl(targetUrl);
  const trusted = parseUrl(trustedOrigin);
  if (!target || !trusted || !WEB_PROTOCOLS.has(target.protocol) || !WEB_PROTOCOLS.has(trusted.protocol)) return undefined;
  if (target.origin !== trusted.origin) return undefined;
  const match = MINI_APP_RUNTIME_PATH.exec(target.pathname);
  if (!match) return undefined;
  return { token: match[1], pathname: target.pathname };
}

function isTrustedMiniAppFrameUrl(targetUrl, trustedOrigin) {
  return Boolean(miniAppRuntimeDocument(targetUrl, trustedOrigin));
}

/**
 * Returns undefined for frames that are not mini-app documents, true for an
 * allowed tokenized entry-document navigation, and false when a mini-app frame
 * is trying to leave its single host-injected entry document.
 */
function isAllowedMiniAppFrameNavigation(targetUrl, currentFrameUrl, trustedOrigin) {
  const current = miniAppRuntimeDocument(currentFrameUrl, trustedOrigin);
  if (current) {
    const target = miniAppRuntimeDocument(targetUrl, trustedOrigin);
    return Boolean(target && target.token === current.token && target.pathname === current.pathname);
  }
  if (String(currentFrameUrl || "") === "about:blank" && isTrustedMiniAppFrameUrl(targetUrl, trustedOrigin)) return true;
  return undefined;
}

function externalNavigationUrl(targetUrl) {
  const target = parseUrl(targetUrl);
  if (!target || !EXTERNAL_PROTOCOLS.has(target.protocol)) return undefined;
  return target.toString();
}

module.exports = {
  externalNavigationUrl,
  isAllowedControlPlaneNavigation,
  isAllowedEmbeddedBrowserFrameUrl,
  isAllowedEmbeddedBrowserUrl,
  isAllowedMiniAppFrameNavigation,
};
