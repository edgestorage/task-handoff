import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { NodeRuntime, RuntimeArtifactIdentity } from "@task-handoff/protocol/control-plane";
import type { ResolvedRuntimeArtifact } from "../runtime-artifacts.ts";
import { LocalDockerExecutor, type CommandRunner } from "./docker.ts";
import { normalizeRuntimeCapabilities, projectRuntimeWorkspaces } from "../runtime-capabilities.ts";
import {
  finalComputerPlatform,
  isManagedRuntimeAdapter,
  type ExecutorContext,
  type InstanceDeleteInput,
  type InstanceDeleteResult,
  type ManagedRuntimeAdapter,
  type RuntimeAdapter,
  type RuntimeLiveness,
} from "./contracts.ts";

// 共享契约定义在 ./contracts.ts；这里保留同名 re-export，既有调用点无需改动。
export { finalComputerPlatform, isManagedRuntimeAdapter } from "./contracts.ts";
export type {
  ExecutorContext,
  ExecutorStartResult,
  ManagedRuntimeAdapter,
  RuntimeAdapter,
  RuntimeLiveness,
} from "./contracts.ts";

function artifactIdentityMatches(actual: Partial<RuntimeArtifactIdentity>, expected: RuntimeArtifactIdentity) {
  return actual.packageName === expected.packageName
    && actual.version === expected.version
    && actual.platform === expected.platform
    && actual.arch === expected.arch
    && actual.formatVersion === expected.formatVersion
    && actual.launcherAbi === expected.launcherAbi
    && actual.entrypoint === expected.entrypoint
    && actual.sha256 === expected.sha256;
}

export class DockerRuntimeAdapter implements RuntimeAdapter {
  readonly managedArtifacts = true as const;
  private readonly executor: LocalDockerExecutor;
  private readonly runCommand: CommandRunner;
  private readonly platform: string;
  private readonly arch: string;
  private readonly mountRoots: readonly string[];

  constructor(
    executor: LocalDockerExecutor,
    runCommand: CommandRunner,
    platform: string,
    arch: string,
    mountRoots: readonly string[] = [],
  ) {
    this.executor = executor;
    this.runCommand = runCommand;
    this.platform = platform;
    this.arch = arch;
    this.mountRoots = mountRoots;
  }

  artifactTarget(context?: ExecutorContext) {
    return this.executor.inspectRuntimeTarget(context?.instance.runtime.containerName);
  }

  resolveInstanceWeb(context: ExecutorContext) {
    return this.executor.resolveInstanceWeb(context);
  }

  resolveNodeAgentUrl(context: ExecutorContext) {
    return this.executor.resolveNodeAgentUrl(context);
  }

  runtimeState(context: ExecutorContext) {
    const containerName = context.instance.runtime.containerName;
    if (!containerName) return Promise.resolve<RuntimeLiveness>("absent");
    return this.executor.runtimeState(containerName);
  }

  async prepareRuntime(context: ExecutorContext, artifact: ResolvedRuntimeArtifact) {
    const containerName = context.instance.runtime.containerName;
    if (!containerName) {
      throw Object.assign(
        new Error(`Instance ${context.instance.id} does not have a Docker container.`),
        { code: "INSTANCE_RUNTIME_INSTALL_FAILED" },
      );
    }
    await this.executor.installRuntimeReleaseWithRecovery({
      containerName,
      expectedContainerId: context.instance.runtime.containerId,
      artifactPath: artifact.archivePath,
      identity: artifact.identity,
    });
  }

  async inspectRuntime(context: ExecutorContext, expected: RuntimeArtifactIdentity) {
    const containerName = context.instance.runtime.containerName;
    if (!containerName) return false;
    return artifactIdentityMatches(await this.executor.inspectRuntimeVersion(containerName), expected);
  }

  start(context: ExecutorContext) {
    return this.executor.start(context, {
      beforeContainerCreate: (imageReference) => this.assertMountsAvailable(imageReference),
    });
  }

  stop(context: ExecutorContext) {
    return this.executor.stop(context);
  }

  restart(context: ExecutorContext) {
    return this.executor.restart(context, context.instance.runtime.containerId);
  }

  delete(context: ExecutorContext, input: InstanceDeleteInput) {
    return this.executor.delete(context, input);
  }

  private async assertLocalEndpoint() {
    const host = process.env.DOCKER_HOST;
    const context = process.env.DOCKER_CONTEXT;
    const endpoint = host && !context ? host : (await this.runCommand("docker", [
      "context", "inspect", "--format", "{{.Endpoints.docker.Host}}",
    ], { timeoutMs: 5_000 })).stdout.trim();
    if (!/^(unix:\/\/\/|npipe:\/\/)/.test(endpoint)) {
      throw Object.assign(new Error("Docker requires a local daemon with access to Node Agent bootstrap and configuration files."), {
        code: "DOCKER_LOCAL_DAEMON_REQUIRED", statusCode: 409,
      });
    }
  }

  async assertCreateAvailable(options: { deferWithoutLocalImage?: boolean } = {}) {
    await this.assertLocalEndpoint();
    const run = (args: string[]) => this.runCommand('docker', args, { timeoutMs: 10_000 });
    const image = (await run(['image', 'ls', '--no-trunc', '--quiet'])).stdout.split(/\s+/).find((id) => /^sha256:[a-f0-9]{64}$/.test(id));
    if (!this.mountRoots.length || (!image && !options.deferWithoutLocalImage)) throw Object.assign(new Error('Docker mount verification requires a local image. Pull an image first.'), {
      code: 'DOCKER_MOUNT_PROBE_UNAVAILABLE', statusCode: 409,
    });
    if (!image) return;
    await this.assertMountsAvailable(image);
  }

  private async assertMountsAvailable(image: string) {
    const run = (args: string[]) => this.runCommand('docker', args, { timeoutMs: 10_000 });
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'th-mount-'));
    const probes: string[] = [];
    try {
      const nonce = randomBytes(24).toString('hex');
      const args = ['create', '--network=none', '--pull=never', '--entrypoint=/unused'];
      for (const root of new Set(this.mountRoots)) {
        await fs.mkdir(root, { recursive: true, mode: 0o700 });
        const probe = await fs.mkdtemp(path.join(root, '.mount-check-'));
        probes.push(probe);
        await fs.writeFile(path.join(probe, 'check'), nonce);
        args.push('--mount', `type=bind,src=${probe},dst=/th-${nonce}/${probes.length},readonly`);
      }
      const container = (await run([...args, image])).stdout.trim();
      if (!/^[a-f0-9]{64}$/.test(container)) throw new Error('Invalid probe container');
      try {
        for (const index of probes.keys()) {
          const target = path.join(scratch, String(index));
          await run(['cp', `${container}:/th-${nonce}/${index + 1}/check`, target]);
          if (!(await fs.lstat(target)).isFile() || await fs.readFile(target, 'utf8') !== nonce) throw new Error('Docker mount mismatch');
        }
      } finally {
        await run(['rm', '-v', container]);
      }
    } catch {
      throw Object.assign(new Error('Docker could not verify Node Agent configuration, bootstrap or transport mounts.'), {
        code: 'DOCKER_MOUNTS_UNAVAILABLE', statusCode: 409,
      });
    } finally {
      await Promise.all([...probes, scratch].map((directory) => fs.rm(directory, { recursive: true, force: true })));
    }
  }

  async check(runtime: NodeRuntime): Promise<Partial<NodeRuntime>> {
    try {
      await this.assertLocalEndpoint();
      const result = await this.runCommand("docker", ["version", "--format", "{{.Server.Version}}"], { timeoutMs: 5_000 });
      const serverVersion = result.stdout.trim();
      return {
        status: "online",
        capabilities: {
          ...normalizeRuntimeCapabilities("docker", runtime.capabilities),
          daemon: {
            status: "online",
            hostPlatform: finalComputerPlatform(this.platform),
            ...(serverVersion ? { serverVersion } : {}),
          },
        },
      };
    } catch (error) {
      return {
        status: "offline",
        capabilities: {
          ...normalizeRuntimeCapabilities("docker", runtime.capabilities),
          daemon: {
            status: "offline",
            hostPlatform: finalComputerPlatform(this.platform),
            error: error instanceof Error ? error.message : String(error),
          },
        },
      };
    }
  }
}

export type RuntimeAdapterMember = {
  type: string;
  adapter: RuntimeAdapter;
};

/**
 * Provider-neutral runtime 成员表（openspec change refactor-runtime-adapter-registry，D1）。
 *
 * 新增 runtime 只需 `register(type, adapter)`，MUST NOT 修改分发实现。未注册类型保持结构化
 * `NODE_RUNTIME_TYPE_UNSUPPORTED`（statusCode 400）且不回退到其它 runtime。
 */
export class RuntimeAdapterRegistry {
  private readonly members = new Map<string, RuntimeAdapter>();
  private readonly bindings = new Map<string, { type: string; adapter: RuntimeAdapter }>();

  private bindingKey(runtime: Pick<NodeRuntime, "nodeId" | "id">) {
    return JSON.stringify([runtime.nodeId, runtime.id]);
  }

  constructor(members: Iterable<RuntimeAdapterMember> = []) {
    for (const member of members) this.register(member.type, member.adapter);
  }

  register(type: string, adapter: RuntimeAdapter) {
    if (this.has(type)) throw new Error(`Runtime type ${type} is already registered.`);
    this.members.set(type, adapter);
    return this;
  }

  bind(runtime: Pick<NodeRuntime, "nodeId" | "id" | "type">, adapter: RuntimeAdapter) {
    const key = this.bindingKey(runtime);
    if (this.members.has(runtime.type) || this.bindings.has(key)) {
      throw new Error(`Runtime ${runtime.id} is already registered.`);
    }
    this.bindings.set(key, { type: runtime.type, adapter });
    return this;
  }

  has(type: string) {
    return this.members.has(type) || [...this.bindings.values()].some(member => member.type === type);
  }

  types() {
    return [...new Set([...this.members.keys(), ...[...this.bindings.values()].map(member => member.type)])];
  }

  private resolve(runtime: NodeRuntime) {
    const binding = this.bindings.get(this.bindingKey(runtime));
    if (binding) return binding.type === runtime.type ? binding.adapter : undefined;
    return this.members.get(runtime.type);
  }

  projectRuntime(runtime: NodeRuntime) {
    const adapter = this.resolve(runtime);
    if (!adapter) return projectRuntimeWorkspaces(runtime, false);
    if (adapter.workspaceProvisioning) {
      return { ...runtime, capabilities: { ...runtime.capabilities, workspaceProvisioning: adapter.workspaceProvisioning(runtime) } };
    }
    return projectRuntimeWorkspaces(runtime, this.members.has(runtime.type));
  }

  forRuntime(runtime: NodeRuntime) {
    const adapter = this.resolve(runtime);
    if (!adapter) {
      throw Object.assign(
        new Error(`Runtime type ${runtime.type} is not supported by this node agent.`),
        { statusCode: 400, code: "NODE_RUNTIME_TYPE_UNSUPPORTED" },
      );
    }
    return adapter;
  }

  private adapters() {
    return new Set([...this.members.values(), ...[...this.bindings.values()].map(member => member.adapter)]);
  }

  managedAdapters(): ManagedRuntimeAdapter[] {
    return [...this.adapters()].filter(isManagedRuntimeAdapter);
  }

  /** 只停止显式声明 `stopOnShutdown` 的成员；受管实例由 runtime 自身持有，Node Agent 退出不得牵连。 */
  async stopAll() {
    for (const adapter of this.adapters()) {
      if (adapter.stopOnShutdown !== true) continue;
      await adapter.stopAll?.();
    }
  }
}
