import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createControlPlaneApp } from "../src/control-plane/http/server.ts";

const ENV_NAME = "TASK_HANDOFF_CLOUD_DEVICE_TRUST_AUTO_APPROVE";

test("control-plane status exposes the cloud device trust auto-approval warning", async (t) => {
  const previous = process.env[ENV_NAME];
  const dataDirs: string[] = [];
  const apps: Array<Awaited<ReturnType<typeof createControlPlaneApp>>> = [];
  const createApp = async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-status-security-warning-"));
    dataDirs.push(dataDir);
    const app = await createControlPlaneApp({
      dataDir,
      logger: false,
      staticDir: path.join(os.tmpdir(), "missing-control-plane-ui"),
      auth: { mode: "disabled" },
      cloudConnectivityEnabled: false,
    });
    apps.push(app);
    return app;
  };
  t.after(async () => {
    if (previous === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previous;
    await Promise.all(apps.map((app) => app.close()));
    for (const dataDir of dataDirs) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  process.env[ENV_NAME] = "1";
  const enabled = await createApp();
  const enabledStatus = await enabled.inject({ method: "GET", url: "/api/control-plane/status" });
  assert.equal(enabledStatus.statusCode, 200, enabledStatus.body);
  assert.deepEqual(enabledStatus.json().data.securityWarnings, [{ code: "cloud-device-trust-auto-approve" }]);

  delete process.env[ENV_NAME];
  const disabled = await createApp();
  const disabledStatus = await disabled.inject({ method: "GET", url: "/api/control-plane/status" });
  assert.equal(disabledStatus.statusCode, 200, disabledStatus.body);
  assert.equal("securityWarnings" in disabledStatus.json().data, false);
});
