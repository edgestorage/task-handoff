const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  WEBAUTHN_KEYCHAIN_ACCESS_GROUP,
  attachWebAuthnAccountSelection,
  configureDesktopWebAuthn,
  resolveWebAuthnOwnerWindow,
  selectWebAuthnAccount,
  webAuthnAccountLabel,
} = require("../src/desktop-webauthn.cjs");

function createMenuHarness() {
  const harness = {
    templates: [],
    popupOptions: [],
    buildFromTemplate(template) {
      harness.templates.push(template);
      return {
        popup(options) {
          harness.popupOptions.push(options);
        },
      };
    },
  };
  return harness;
}

function nextImmediate() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("desktop webauthn configures the macOS touch id platform authenticator", () => {
  const calls = [];
  const logs = [];
  const result = configureDesktopWebAuthn({
    app: {
      configureWebAuthn(options) {
        calls.push(options);
      },
    },
    platform: "darwin",
    logInfo: (line) => logs.push(line),
    logError: (line) => logs.push(line),
  });
  assert.deepEqual(result, { configured: true, reason: "touch-id" });
  assert.deepEqual(calls, [{ touchID: { keychainAccessGroup: WEBAUTHN_KEYCHAIN_ACCESS_GROUP } }]);
  assert.match(logs[0], /webauthn touch id platform authenticator configured keychainAccessGroup=M75UTP47ZL\.com\.taskhandoff\.desktop\.webauthn/);
});

test("desktop webauthn skips other platforms and reports configuration failures", () => {
  let called = false;
  const nonDarwin = configureDesktopWebAuthn({
    app: { configureWebAuthn() { called = true; } },
    platform: "win32",
  });
  assert.deepEqual(nonDarwin, { configured: false, reason: "unsupported-platform" });
  assert.equal(called, false);

  const errors = [];
  const unavailable = configureDesktopWebAuthn({
    app: {},
    platform: "darwin",
    logError: (line) => errors.push(line),
  });
  assert.deepEqual(unavailable, { configured: false, reason: "api-unavailable" });
  assert.match(errors[0], /app\.configureWebAuthn is missing/);

  const failed = configureDesktopWebAuthn({
    app: { configureWebAuthn() { throw new Error("bad access group"); } },
    platform: "darwin",
    logError: (line) => errors.push(line),
  });
  assert.deepEqual(failed, { configured: false, reason: "configure-failed" });
  assert.match(errors[1], /configuration failed error=bad access group/);
});

test("macOS signing entitlements match the configured webauthn keychain group", () => {
  const entitlements = fs.readFileSync(path.resolve(__dirname, "../../../build/entitlements.mac.plist"), "utf8");
  const inheritEntitlements = fs.readFileSync(path.resolve(__dirname, "../../../build/entitlements.mac.inherit.plist"), "utf8");
  assert.match(
    entitlements,
    /<key>keychain-access-groups<\/key>\s*<array>\s*<string>M75UTP47ZL\.com\.taskhandoff\.desktop\.webauthn<\/string>\s*<\/array>/,
  );
  assert.doesNotMatch(inheritEntitlements, /keychain-access-groups/);
  assert.equal(WEBAUTHN_KEYCHAIN_ACCESS_GROUP, "M75UTP47ZL.com.taskhandoff.desktop.webauthn");
});

test("desktop webauthn lists passkey accounts with human-readable labels", () => {
  assert.equal(webAuthnAccountLabel({ displayName: "Alice", name: "alice@example.com" }), "Alice (alice@example.com)");
  assert.equal(webAuthnAccountLabel({ displayName: "Alice", name: "Alice" }), "Alice");
  assert.equal(webAuthnAccountLabel({ name: "  alice@example.com  " }), "alice@example.com");
  assert.equal(webAuthnAccountLabel({}), "Passkey");
  assert.equal(webAuthnAccountLabel({ displayName: "x".repeat(130) }).length, 120);
});

test("desktop webauthn selects the only discoverable account without a chooser", () => {
  const menu = createMenuHarness();
  const selected = [];
  const result = selectWebAuthnAccount({
    details: {
      relyingPartyId: "example.com",
      accounts: [{ credentialId: "cred-1", name: "alice@example.com" }],
    },
    callback: (credentialId) => selected.push(credentialId),
  }, { Menu: menu });
  assert.deepEqual(result, { opened: false, reason: "single-account" });
  assert.deepEqual(selected, ["cred-1"]);
  assert.equal(menu.templates.length, 0);
});

test("desktop webauthn cancels requests without accounts or a chooser", () => {
  const selected = [];
  const errors = [];
  const empty = selectWebAuthnAccount({
    details: { relyingPartyId: "example.com", accounts: [] },
    callback: (credentialId) => selected.push(credentialId),
  });
  assert.deepEqual(empty, { opened: false, reason: "no-accounts" });
  assert.deepEqual(selected, [undefined]);

  const unavailable = selectWebAuthnAccount({
    details: {
      relyingPartyId: "example.com",
      accounts: [{ credentialId: "cred-1" }, { credentialId: "cred-2" }],
    },
    callback: (credentialId) => selected.push(credentialId),
  }, { logError: (line) => errors.push(line) });
  assert.deepEqual(unavailable, { opened: false, reason: "menu-unavailable" });
  assert.deepEqual(selected, [undefined, undefined]);
  assert.match(errors[0], /Menu API is missing/);
});

test("desktop webauthn account chooser selects and cancels exactly once", async () => {
  const menu = createMenuHarness();
  const selected = [];
  const logs = [];
  const result = selectWebAuthnAccount({
    details: {
      relyingPartyId: "example.com",
      accounts: [
        { credentialId: "cred-1", displayName: "Alice", name: "alice@example.com" },
        { credentialId: "cred-2", displayName: "Bob", name: "bob@example.com" },
      ],
    },
    callback: (credentialId) => selected.push(credentialId),
  }, { Menu: menu, logInfo: (line) => logs.push(line) });
  assert.deepEqual(result, { opened: true, reason: "menu-opened" });
  assert.deepEqual(menu.templates[0].map((item) => item.label), ["Alice (alice@example.com)", "Bob (bob@example.com)"]);
  assert.match(logs[0], /account chooser opened rpId=example\.com accounts=2/);

  menu.templates[0][1].click();
  menu.popupOptions[0].callback();
  await nextImmediate();
  assert.deepEqual(selected, ["cred-2"]);

  selectWebAuthnAccount({
    details: {
      relyingPartyId: "example.com",
      accounts: [{ credentialId: "cred-1" }, { credentialId: "cred-2" }],
    },
    callback: (credentialId) => selected.push(credentialId),
  }, { Menu: menu });
  menu.popupOptions[1].callback();
  await nextImmediate();
  assert.deepEqual(selected, ["cred-2", undefined]);
});

test("desktop webauthn resolves the owner window through webview hosts", () => {
  const frame = { id: "frame" };
  const host = { id: "host" };
  const guest = { id: "guest", hostWebContents: host };
  const window = { isDestroyed: () => false };
  const options = {
    BrowserWindow: {
      fromWebContents(contents) {
        return contents === host ? window : null;
      },
      getFocusedWindow() {
        return null;
      },
    },
    webContents: {
      fromFrame(value) {
        return value === frame ? guest : undefined;
      },
    },
  };
  assert.equal(resolveWebAuthnOwnerWindow({ frame }, options), window);

  const focused = { isDestroyed: () => false };
  assert.equal(resolveWebAuthnOwnerWindow({ frame: null }, {
    BrowserWindow: { fromWebContents: () => null, getFocusedWindow: () => focused },
    webContents: options.webContents,
  }), focused);
});

test("desktop webauthn account selection listener is reference counted per session", async () => {
  const session = new EventEmitter();
  const menu = createMenuHarness();
  const selected = [];
  const disposeA = attachWebAuthnAccountSelection(session, { Menu: menu });
  const disposeB = attachWebAuthnAccountSelection(session, { Menu: menu });
  assert.equal(session.listenerCount("select-webauthn-account"), 1);

  session.emit("select-webauthn-account", {}, {
    relyingPartyId: "example.com",
    accounts: [{ credentialId: "cred-1" }, { credentialId: "cred-2" }],
  }, (credentialId) => selected.push(credentialId));
  menu.templates[0][0].click();
  await nextImmediate();
  assert.deepEqual(selected, ["cred-1"]);

  disposeA();
  assert.equal(session.listenerCount("select-webauthn-account"), 1);
  disposeB();
  assert.equal(session.listenerCount("select-webauthn-account"), 0);
});

test("main wires webauthn configuration into app startup and browser session owners", () => {
  const main = fs.readFileSync(path.resolve(__dirname, "../src/main.cjs"), "utf8");
  const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
  const workflow = fs.readFileSync(path.resolve(__dirname, "../../../.github/workflows/desktop-release.yml"), "utf8");
  assert.match(main, /const \{ attachWebAuthnAccountSelection, configureDesktopWebAuthn \} = require\("\.\/desktop-webauthn\.cjs"\)/);
  assert.match(main, /app\.whenReady\(\)\.then\(\(\) => \{[\s\S]*?configureDesktopWebAuthn\(\{ app, platform: process\.platform, logInfo, logError \}\)[\s\S]*?configureDesktopWebAuthnSession\(session\.defaultSession\)/);
  assert.match(main, /new DesktopThMiniAppDebugRegistry\(\{[\s\S]*?configureWebAuthnSession: configureDesktopWebAuthnSession/);
  assert.match(main, /new DesktopBrowserContextManager\(\{[\s\S]*?configureWebAuthnSession: configureDesktopWebAuthnSession/);
  assert.match(packageJson.scripts.build, /node --check src\/desktop-webauthn\.cjs/);
  assert.match(workflow, /M75UTP47ZL\.com\.taskhandoff\.desktop\.webauthn/);
  assert.match(workflow, /MAC_PROVISIONING_PROFILE/);
  assert.match(workflow, /--config\.mac\.provisioningProfile="\$MAC_PROVISIONING_PROFILE_PATH"/);
  assert.match(workflow, /Signed TaskHandoff\.app is missing its embedded macOS provisioning profile/);
  assert.match(workflow, /must not carry keychain-access-groups/);
});
