import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { GitCredentialBroker } from "@task-handoff/controlled-instance/web/git-credential-broker";
import { NodeAgentRegistrationClient } from "@task-handoff/controlled-instance/web/node-agent-client";
import { RuntimeArtifactIdentitySchema } from "@task-handoff/protocol/control-plane";
import { materializeDockerBootstrapAssets } from "@task-handoff/node-agent/bootstrap-assets";
import { kubernetesWorkspaceIdentity, matchesKubernetesWorkspaceIdentity } from "./kubernetes-workspace-identity.ts";

const root = "/mnt/instance";
const runtime = path.join(root, "runtime");
const imageRoot = "/opt/task-handoff/node-agent";
let stage = "directories";
function reportStage(value: string) {
  stage = value;
  process.stdout.write(`TASK_HANDOFF_KUBERNETES_INIT_STAGE=${stage}\n`);
}

function directory(name: string, uid: number, gid: number) {
  const target = path.join(root, name);
  if (fs.existsSync(target)) {
    if (!fs.lstatSync(target).isDirectory()) throw new Error("Instance persistent directory is not a directory.");
  } else {
    fs.mkdirSync(target, { mode: 0o755 }); fs.chownSync(target, uid, gid);
  }
  return target;
}

async function sha256File(file: string) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { shell: false, env, stdio: ["ignore", "inherit", "inherit"] });
    child.once("error", () => reject(new Error("Kubernetes initialization could not launch a required tool.")));
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error("Kubernetes initialization failed; inspect the initContainer stage diagnostics.")));
  });
}

async function initializeWorkspace(uid: number, gid: number) {
  const workspace = directory("workspace", uid, gid);
  const identity = kubernetesWorkspaceIdentity(process.env);
  const marker = ".task-handoff-workspace-ready.json";
  const ready = path.join(workspace, marker);
  if (fs.existsSync(ready)) {
    if (!matchesKubernetesWorkspaceIdentity(fs.readFileSync(ready, "utf8"), identity)) throw new Error("Existing workspace belongs to a different source or instance.");
    return; // fully materialized workspaces restart without contacting the Agent
  }
  if (fs.readdirSync(workspace).length) throw new Error("Refusing to overwrite a non-empty unowned workspace.");
  const staging = path.join(root, ".workspace-staging");
  const owner = path.join(staging, "owner.json");
  if (fs.existsSync(staging)) {
    if (!fs.lstatSync(staging).isDirectory() || !fs.existsSync(owner) || !matchesKubernetesWorkspaceIdentity(fs.readFileSync(owner, "utf8"), identity)) throw new Error("Workspace staging ownership does not match.");
    fs.rmSync(staging, { recursive: true });
  }
  fs.mkdirSync(staging, { mode: 0o755 });
  fs.writeFileSync(owner, identity, { mode: 0o600 });
  const destination = path.join(staging, "checkout");
  fs.mkdirSync(destination); fs.chownSync(destination, uid, gid);
  const privateConfig = JSON.parse(fs.readFileSync("/run/task-handoff/private/private-config.json", "utf8"));
  if (privateConfig.instanceId !== process.env.TASK_HANDOFF_INSTANCE_ID || typeof privateConfig.instanceCredential !== "string") throw new Error("Invalid instance private identity.");
  const client = new NodeAgentRegistrationClient({ controlMode: "controlled", nodeAgentUrl: process.env.TASK_HANDOFF_NODE_AGENT_URL,
    registrationToken: privateConfig.instanceCredential, instanceId: privateConfig.instanceId, heartbeatIntervalMs: 10_000 }, async () => { throw new Error("Init helper does not register as a business process."); });
  const socketPath = "/run/task-handoff/git-runtime/broker.sock";
  const broker = new GitCredentialBroker({ socketPath, filesystemOwner: { uid, gid }, runtimeDir: "/run/task-handoff/git-runtime", nodeAgentClient: () => client });
  await broker.start();
  // Git runs as the image's supported agent user; only public socket/pin data
  // crosses this filesystem boundary. Credentials remain in broker memory.
  fs.chownSync(path.dirname(socketPath), uid, gid); fs.chownSync(socketPath, uid, gid);
  try {
    await run("bash", [path.join(imageRoot, "docker/git-provision.sh")], { ...process.env,
      TASK_HANDOFF_GIT_PROVISION_WORKSPACE: destination, TASK_HANDOFF_GIT_BROKER_MODE: "1", TASK_HANDOFF_GIT_CREDENTIAL_SOCKET: socketPath });
    fs.writeFileSync(path.join(destination, marker), identity, { mode: 0o644 });
    fs.chownSync(path.join(destination, marker), uid, gid);
    fs.rmdirSync(workspace); fs.renameSync(destination, workspace);
    fs.rmSync(staging, { recursive: true });
    const operationId = process.env.TASK_HANDOFF_GIT_WORKSPACE_OPERATION_ID;
    if (operationId) {
      const response = await fetch(`${process.env.TASK_HANDOFF_NODE_AGENT_URL}/api/node-agent/instances/${encodeURIComponent(privateConfig.instanceId)}/git-credentials/workspace/complete`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${privateConfig.instanceCredential}` },
        body: JSON.stringify({ operationId }), signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("Workspace is materialized but its operation receipt is pending.");
    }
  } finally { await broker.close(); }
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce<string[][]>((pairs, value, index, all) => index % 2 === 0 ? [...pairs, [value, all[index + 1]]] : pairs, []));
  const uid = Number(args["--uid"]), gid = Number(args["--gid"]);
  // Current supported environment images define agent:agent as 1000:1000. Do
  // not silently chown user data to an identity the image cannot execute as.
  if (uid !== 1000 || gid !== 1000) throw new Error("Supported Kubernetes environment images require agent uid/gid 1000.");
  for (const name of ["data", "agent-home", "workspace"]) directory(name, uid, gid);
  directory("runtime", 0, 0);
  // Materialize current rescue infrastructure before examining an older release.
  reportStage("bootstrap");
  materializeDockerBootstrapAssets(path.join(runtime, "bootstrap"), path.join(imageRoot, "docker"));
  const version = args["--version"];
  if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,79}$/.test(version ?? "")) throw new Error("Invalid bundled release version.");
  reportStage("artifact-integrity");
  const stem = path.join(imageRoot, "runtime-artifacts", `controlled-instance-runtime-${version}-linux-universal`);
  const identity = RuntimeArtifactIdentitySchema.parse(JSON.parse(fs.readFileSync(`${stem}.manifest.json`, "utf8")));
  const packageVersion = JSON.parse(fs.readFileSync(path.join(imageRoot, "package.json"), "utf8")).version;
  const checksum = fs.readFileSync(`${stem}.tar.gz.sha256`, "utf8").trim().split(/\s+/)[0];
  if (identity.version !== version || packageVersion !== version || identity.sha256 !== args["--sha256"]
    || identity.platform !== "linux" || identity.arch !== "universal" || identity.launcherAbi !== 1
    || !/^[a-f0-9]{64}$/.test(checksum) || await sha256File(`${stem}.tar.gz`) !== checksum) throw new Error("Bundled runtime integrity verification failed.");
  reportStage("runtime-install");
  const install = spawnSync("node", [path.join(runtime, "bootstrap/runtime-installer.mjs"), "install", "--artifact", `${stem}.tar.gz`,
    "--version", identity.version, "--sha256", identity.sha256, "--platform", identity.platform, "--arch", identity.arch, "--launcher-abi", String(identity.launcherAbi)],
    { env: { ...process.env, TASK_HANDOFF_INSTANCE_RUNTIME_ROOT: runtime }, encoding: "utf8", maxBuffer: 32768 });
  if (install.status !== 0) throw new Error("Bundled runtime could not be installed or verified.");
  reportStage("workspace");
  if (process.env.TASK_HANDOFF_WORKSPACE_MODE !== "persistent-volume") await initializeWorkspace(uid, gid);
  reportStage("ready");
}

main().catch(() => { process.stderr.write(`TASK_HANDOFF_KUBERNETES_INIT_ERROR=${stage}\n`); process.exitCode = 1; });
