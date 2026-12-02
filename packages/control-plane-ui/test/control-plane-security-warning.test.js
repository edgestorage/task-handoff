import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const root = new URL("../src/", import.meta.url);
const read = (relativePath) => fs.readFileSync(new URL(relativePath, root), "utf8");

test("cloud device trust auto-approval renders a persistent security warning", () => {
  const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
  const styles = read("apps/control-plane/ControlPlaneWorkbench.css");
  const english = read("i18n/locales/en-US/navigation.ts");
  const chinese = read("i18n/locales/zh-CN/navigation.ts");

  assert.match(workbench, /controlPlane\.data\.value\?\.securityWarnings\?\.some/);
  assert.match(workbench, /warning\.code === ControlPlaneSecurityWarningCode\.CloudDeviceTrustAutoApprove/);
  assert.match(workbench, /'has-security-warning': cloudDeviceTrustAutoApproveWarning/);
  assert.match(workbench, /class="control-plane-security-warning" role="alert"/);
  assert.match(workbench, /TASK_HANDOFF_CLOUD_DEVICE_TRUST_AUTO_APPROVE/);
  assert.match(workbench, /navigation\.securityWarnings\.cloudDeviceTrustAutoApprove\.title/);
  assert.match(styles, /\.control-plane-security-warning \{[^}]*display: flex;[^}]*font-size: 12px/);
  assert.match(styles, /\.control-plane-security-warning-message code \{[^}]*font-size: 12px/);
  assert.match(english, /cloudDeviceTrustAutoApprove: \{/);
  assert.match(chinese, /cloudDeviceTrustAutoApprove: \{/);
});

test("security warning layout does not affect the shell when disabled", () => {
  const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
  const styles = read("apps/control-plane/ControlPlaneWorkbench.css");
  const shellRule = styles.match(/\.control-plane-shell \{([\s\S]*?)\}/)?.[1] ?? "";

  assert.doesNotMatch(shellRule, /display:\s*flex/);
  assert.match(styles, /\.control-plane-shell\.has-security-warning \{[\s\S]*?display: flex;[\s\S]*?flex-direction: column;/);
  assert.match(styles, /\.control-plane-shell\.has-security-warning \.control-plane-workbench \{[\s\S]*?flex: 1 1 auto;[\s\S]*?height: auto;/);
  assert.match(workbench, /<\/main>\s*<Transition name="workbench-loading">/);
});
