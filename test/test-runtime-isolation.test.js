const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

test("direct workspace tests cannot inherit a live node-agent registration", () => {
  const result = spawnSync(process.execPath, ["--input-type=commonjs"], {
    input: `
      const assert = require('node:assert/strict');
      require(${JSON.stringify(require.resolve("./workspace-require.js"))}).registerWorkspaceRequire();
      for (const name of ['CONTROL_MODE', 'NODE_AGENT_URL', 'REGISTRATION_TOKEN', 'INSTANCE_ID']) {
        assert.equal(process.env['TASK_HANDOFF_' + name], undefined, name);
      }
    `,
    env: {
      PATH: process.env.PATH,
      NODE_TEST_CONTEXT: "child-v8",
      TASK_HANDOFF_CONTROL_MODE: "controlled",
      TASK_HANDOFF_NODE_AGENT_URL: "http://node.invalid",
      TASK_HANDOFF_REGISTRATION_TOKEN: "fixture-only",
      TASK_HANDOFF_INSTANCE_ID: "inst_fixture",
    },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("test runtime strips inherited live instance state but preserves explicit test controls", () => {
  const setupPath = path.join(__dirname, "setup-isolated-runtime.mjs");
  const result = spawnSync(process.execPath, [
    "--import",
    setupPath,
    "--input-type=module",
    "--eval",
    `process.stdout.write(JSON.stringify({
      instanceId: process.env.TASK_HANDOFF_INSTANCE_ID ?? null,
      gitSocket: process.env.TASK_HANDOFF_GIT_CREDENTIAL_SOCKET ?? null,
      cloudEnvironment: process.env.TASK_HANDOFF_CLOUD_ENV ?? null,
      dataDir: process.env.TASK_HANDOFF_DATA_DIR,
      postgresUrl: process.env.TASK_HANDOFF_TEST_POSTGRES_URL,
      imageProfile: process.env.TASK_HANDOFF_IMAGE_PROFILE
    }))`,
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      TASK_HANDOFF_INSTANCE_ID: "inst_live",
      TASK_HANDOFF_GIT_CREDENTIAL_SOCKET: "/private/tmp/live-instance/broker.sock",
      TASK_HANDOFF_CLOUD_ENV: "production",
      TASK_HANDOFF_TEST_POSTGRES_URL: "postgres://test.invalid/task-handoff",
      TASK_HANDOFF_IMAGE_PROFILE: "codex",
    },
  });

  assert.equal(result.status, 0, result.stderr);
  const isolated = JSON.parse(result.stdout);
  assert.equal(isolated.instanceId, null);
  assert.equal(isolated.gitSocket, null);
  assert.equal(isolated.cloudEnvironment, null);
  assert.match(isolated.dataDir, /task-handoff-test-runtime-/);
  assert.equal(isolated.postgresUrl, "postgres://test.invalid/task-handoff");
  assert.equal(isolated.imageProfile, "codex");
});
