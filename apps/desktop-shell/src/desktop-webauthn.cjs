const WEBAUTHN_KEYCHAIN_ACCESS_GROUP = "M75UTP47ZL.com.taskhandoff.desktop.webauthn";
const MAX_ACCOUNT_LABEL_LENGTH = 120;
const webAuthnSessionBindings = new WeakMap();

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function cleanLabel(value, maxLength = MAX_ACCOUNT_LABEL_LENGTH) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1)}…`;
}

function configureDesktopWebAuthn(options = {}) {
  const {
    app,
    platform = process.platform,
    keychainAccessGroup = WEBAUTHN_KEYCHAIN_ACCESS_GROUP,
    logInfo,
    logError,
  } = options;
  if (platform !== "darwin") return { configured: false, reason: "unsupported-platform" };
  if (!app || typeof app.configureWebAuthn !== "function") {
    logError?.("[desktop-shell] webauthn touch id platform authenticator unavailable: app.configureWebAuthn is missing");
    return { configured: false, reason: "api-unavailable" };
  }
  try {
    app.configureWebAuthn({ touchID: { keychainAccessGroup } });
    logInfo?.(`[desktop-shell] webauthn touch id platform authenticator configured keychainAccessGroup=${keychainAccessGroup}`);
    return { configured: true, reason: "touch-id" };
  } catch (error) {
    logError?.(`[desktop-shell] webauthn touch id platform authenticator configuration failed error=${errorMessage(error)}`);
    return { configured: false, reason: "configure-failed" };
  }
}

function webAuthnSessionDisposer(targetSession, binding) {
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = webAuthnSessionBindings.get(targetSession);
    if (!current || current !== binding) return;
    current.references -= 1;
    if (current.references > 0) return;
    webAuthnSessionBindings.delete(targetSession);
    if (typeof targetSession.removeListener === "function") {
      targetSession.removeListener("select-webauthn-account", binding.listener);
    } else {
      targetSession.off?.("select-webauthn-account", binding.listener);
    }
  };
}

function attachWebAuthnAccountSelection(targetSession, options = {}) {
  if (!targetSession || typeof targetSession.on !== "function") return () => undefined;
  const existing = webAuthnSessionBindings.get(targetSession);
  if (existing) {
    existing.references += 1;
    return webAuthnSessionDisposer(targetSession, existing);
  }
  const listener = (_event, details, callback) => {
    selectWebAuthnAccount({ details, callback }, options);
  };
  targetSession.on("select-webauthn-account", listener);
  const binding = { listener, references: 1 };
  webAuthnSessionBindings.set(targetSession, binding);
  return webAuthnSessionDisposer(targetSession, binding);
}

function webAuthnAccountLabel(account) {
  const displayName = cleanLabel(account?.displayName);
  const name = cleanLabel(account?.name);
  if (displayName && name && displayName !== name) return `${displayName} (${name})`;
  return displayName || name || "Passkey";
}

function resolveWebAuthnOwnerWindow(details, options = {}) {
  const { BrowserWindow, webContents } = options;
  let contents;
  try {
    if (details?.frame && typeof webContents?.fromFrame === "function") {
      contents = webContents.fromFrame(details.frame);
    }
  } catch {
    contents = undefined;
  }
  for (let depth = 0; contents && depth < 4; depth += 1) {
    let window;
    try {
      window = BrowserWindow?.fromWebContents?.(contents);
    } catch {
      window = undefined;
    }
    if (window && !window.isDestroyed?.()) return window;
    contents = contents.hostWebContents || undefined;
  }
  try {
    const focused = BrowserWindow?.getFocusedWindow?.();
    if (focused && !focused.isDestroyed?.()) return focused;
  } catch {
    // Focus lookup is best-effort; the account menu can still open without a parent window.
  }
  return undefined;
}

function selectWebAuthnAccount(input = {}, options = {}) {
  const details = input.details;
  const accounts = Array.isArray(details?.accounts)
    ? details.accounts.filter((account) => typeof account?.credentialId === "string" && account.credentialId.length > 0)
    : [];
  let settled = false;
  const finish = (credentialId) => {
    if (settled) return;
    settled = true;
    try {
      input.callback?.(credentialId || undefined);
    } catch (error) {
      options.logError?.(`[desktop-shell] webauthn account selection callback failed error=${errorMessage(error)}`);
    }
  };
  if (accounts.length === 0) {
    finish(undefined);
    return { opened: false, reason: "no-accounts" };
  }
  if (accounts.length === 1) {
    finish(accounts[0].credentialId);
    return { opened: false, reason: "single-account" };
  }
  const Menu = options.Menu;
  if (!Menu || typeof Menu.buildFromTemplate !== "function") {
    options.logError?.("[desktop-shell] webauthn account chooser unavailable: Menu API is missing");
    finish(undefined);
    return { opened: false, reason: "menu-unavailable" };
  }
  const relyingPartyId = cleanLabel(details?.relyingPartyId);
  let menu;
  try {
    menu = Menu.buildFromTemplate(accounts.map((account) => ({
      label: webAuthnAccountLabel(account),
      click: () => finish(account.credentialId),
    })));
  } catch (error) {
    options.logError?.(`[desktop-shell] webauthn account chooser build failed rpId=${relyingPartyId} error=${errorMessage(error)}`);
    finish(undefined);
    return { opened: false, reason: "menu-build-failed" };
  }
  const window = resolveWebAuthnOwnerWindow(details, options);
  try {
    menu.popup({
      ...(window ? { window } : {}),
      callback: () => {
        setImmediate(() => finish(undefined));
      },
    });
    options.logInfo?.(`[desktop-shell] webauthn account chooser opened rpId=${relyingPartyId} accounts=${accounts.length}`);
    return { opened: true, reason: "menu-opened" };
  } catch (error) {
    options.logError?.(`[desktop-shell] webauthn account chooser failed rpId=${relyingPartyId} error=${errorMessage(error)}`);
    finish(undefined);
    return { opened: false, reason: "menu-popup-failed" };
  }
}

module.exports = {
  WEBAUTHN_KEYCHAIN_ACCESS_GROUP,
  attachWebAuthnAccountSelection,
  configureDesktopWebAuthn,
  resolveWebAuthnOwnerWindow,
  selectWebAuthnAccount,
  webAuthnAccountLabel,
};
