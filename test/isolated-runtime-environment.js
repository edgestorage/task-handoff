const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), `task-handoff-test-runtime-${process.pid}-`));
const dataDir = path.join(runtimeRoot, "data");

const testControlEnvironment = new Set([
  "TASK_HANDOFF_DOCKER_GIT_INTEGRATION",
  "TASK_HANDOFF_DOCKER_INTEGRATION",
  "TASK_HANDOFF_DOCKER_TEST_IMAGE",
  "TASK_HANDOFF_IMAGE_CAPABILITIES",
  "TASK_HANDOFF_IMAGE_PROFILE",
  "TASK_HANDOFF_REAL_CODEX_TIMELINE_THREAD_ID",
  "TASK_HANDOFF_TEST_BUN_BIN",
  "TASK_HANDOFF_TEST_POSTGRES_URL",
]);

// A developer shell may be the live controlled instance. Inherited identity,
// sockets, cloud credentials, and runtime paths would let test processes mutate
// that instance or each other, so only explicit test controls survive.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("TASK_HANDOFF_") && !testControlEnvironment.has(name)) delete process.env[name];
}

process.env.TASK_HANDOFF_CONTROL_PLANE_LOCK_PATH = path.join(runtimeRoot, "control-plane.lock");
process.env.TASK_HANDOFF_NODE_AGENT_LOCK_PATH = path.join(runtimeRoot, "node-agent.lock");
process.env.TASK_HANDOFF_LOCAL_CONTROLLED_INSTANCE_LOCK_PATH = path.join(runtimeRoot, "local-controlled-instance.lock");
process.env.TASK_HANDOFF_CONFIG = path.join(runtimeRoot, "config.json");
process.env.TASK_HANDOFF_DATA_DIR = dataDir;
process.env.TASK_HANDOFF_APP_CATALOG_DIR = path.join(dataDir, "app-catalog");
process.env.TASK_HANDOFF_APP_SESSION_DIR = path.join(dataDir, "app-sessions");
process.env.TASK_HANDOFF_RUNTIME_DIR = path.join(dataDir, "runtime");
process.env.TASK_HANDOFF_EVENTS_DIR = path.join(dataDir, "events");
process.env.TASK_HANDOFF_ARTIFACT_DIR = path.join(dataDir, "artifacts");
process.env.TASK_HANDOFF_LOG_DIR = path.join(dataDir, "logs");
process.env.TASK_HANDOFF_WEB_TOKEN_FILE = path.join(dataDir, "web-token");
process.env.TASK_HANDOFF_CONTROL_PLANE_DATA_DIR = path.join(runtimeRoot, "control-plane");
process.env.TASK_HANDOFF_NODE_AGENT_DATA_DIR = path.join(runtimeRoot, "node-agent");

process.once("exit", () => {
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
});
