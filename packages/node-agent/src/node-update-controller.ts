import type { FastifyInstance } from "fastify";
import {
  ApplyUpdateRequestSchema,
  UpdateCheckRequestSchema,
  UpdateCheckResultSchema,
  type ControlledInstance,
  type UpdateChannel,
  type UpdateCheckResult,
} from "@task-handoff/protocol/control-plane";
import { isBunRuntime } from "@task-handoff/core/core/javascript-runtime";
import { createSecret } from "@task-handoff/runtime-shared/persistence/store";
import type { NodeAgentReleaseObservation } from "@task-handoff/protocol/node-agent-updates";
import type { CommandRunner } from "./runtimes/docker.ts";
import {
  checkNodeAgentUpdate,
  discoverNodeAgentUpdate,
  NpmUpdateReleaseSource,
  npmCommand,
  resolveNodeAgentUpdateWorker,
  resolveNodeUpdatePackage,
  type NodeUpdateJobs,
} from "./updates.ts";

const UPDATE_PREFLIGHT_TTL_MS = 10 * 60 * 1_000;
const UPDATE_WORKER_CLAIM_TIMEOUT_MS = 5_000;
const UPDATE_WORKER_CLAIM_POLL_MS = 50;
const RELEASE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const RELEASE_CHECK_RETRY_MS = 15 * 60 * 1_000;
const NodeAgentApplyUpdateRequestSchema = ApplyUpdateRequestSchema;

type Options = {
  nodeId: string;
  jobs: NodeUpdateJobs;
  runCommand: CommandRunner;
  currentRuntimeVersion(): string;
  listInstances(): ControlledInstance[];
  moduleDir: string;
  desktopBundled?: boolean;
  managedUpdateSupport?(selection: { packageName: string; installPrefix: string }): { supported: boolean; reason?: string };
  workerClaimTimeoutMs?: number;
  workerClaimPollMs?: number;
  onReleaseObserved?(channel: UpdateChannel): void;
};

function updateImpact(instances: ControlledInstance[]): UpdateCheckResult["impact"] {
  const running = instances.filter((instance) => !["created", "stopped", "failed"].includes(instance.status));
  const runningIds = new Set(running.map((instance) => instance.id));
  const active = running.filter((instance) => instance.apps.runningCount > 0 || instance.aiSessions.runningCount > 0);
  return {
    runningInstanceCount: running.length,
    stoppedInstanceCount: instances.length - running.length,
    activeInstanceCount: active.length,
    restartInstanceCount: running.length,
    runningInstanceIds: running.map((instance) => instance.id).sort(),
    stoppedInstanceIds: instances.filter((instance) => !runningIds.has(instance.id)).map((instance) => instance.id).sort(),
    activeInstanceIds: active.map((instance) => instance.id).sort(),
  };
}

export class NodeUpdateController {
  private readonly preflights = new Map<string, {
    result: UpdateCheckResult;
    relatedCurrentVersions: string[];
    expiresAt: number;
  }>();
  private readonly options: Options;
  private readonly releaseSource: NpmUpdateReleaseSource;
  private readonly observations = new Map<UpdateChannel, NodeAgentReleaseObservation>();
  private readonly pendingObservations = new Map<UpdateChannel, Promise<NodeAgentReleaseObservation>>();
  private readonly releaseTimers = new Map<UpdateChannel, ReturnType<typeof setTimeout>>();
  private closed = false;
  private applying = false;

  constructor(options: Options) {
    this.options = options;
    this.releaseSource = new NpmUpdateReleaseSource(options.runCommand);
  }

  private async resolveTarget(channel: UpdateChannel) {
    const selection = await resolveNodeUpdatePackage(this.options.runCommand, this.options.moduleDir);
    const currentRuntimeVersion = this.options.currentRuntimeVersion();
    const support = this.options.managedUpdateSupport?.(selection) || { supported: true };
    return {
      selection,
      support,
      lookup: {
        channel,
        packageName: selection.packageName,
        currentVersion: selection.currentVersion || currentRuntimeVersion,
        relatedCurrentVersions: this.relatedCurrentVersions(selection, currentRuntimeVersion),
        impact: updateImpact(this.options.listInstances()),
      },
    };
  }

  private unavailableTarget(target: Awaited<ReturnType<NodeUpdateController["resolveTarget"]>>) {
    const { channel, currentVersion, impact } = target.lookup;
    return UpdateCheckResultSchema.parse({
      source: "npm",
      channel,
      currentVersion,
      availableVersion: currentVersion || "unavailable",
      impact,
      updateAvailable: false,
      supported: false,
      reason: target.support.reason || "Managed updates are unavailable on this node.",
      checkedAt: new Date().toISOString(),
    });
  }

  async discover(input: unknown) {
    const { channel } = UpdateCheckRequestSchema.parse(input);
    const target = await this.resolveTarget(channel);
    const check = target.support.supported
      ? await discoverNodeAgentUpdate(target.lookup, this.releaseSource)
      : this.unavailableTarget(target);
    return { packageName: target.selection.packageName, check };
  }

  readObservation(input: unknown) {
    const { channel } = UpdateCheckRequestSchema.parse(input);
    return this.observations.get(channel) ?? null;
  }

  observeRelease(input: unknown) {
    const { channel } = UpdateCheckRequestSchema.parse(input);
    const current = this.pendingObservations.get(channel);
    if (current) return current;
    clearTimeout(this.releaseTimers.get(channel));
    this.releaseTimers.delete(channel);
    const observation = this.probeRelease(channel).then((result) => {
      if (!this.closed) {
        this.observations.set(channel, result);
        this.options.onReleaseObserved?.(channel);
        if (result.status !== "unsupported") {
          const interval = result.status === "error" ? RELEASE_CHECK_RETRY_MS : RELEASE_CHECK_INTERVAL_MS;
          const timer = setTimeout(() => {
            void this.observeRelease({ channel });
          }, Math.round(interval * (0.9 + Math.random() * 0.2)));
          timer.unref();
          this.releaseTimers.set(channel, timer);
        }
      }
      return result;
    }).finally(() => this.pendingObservations.delete(channel));
    this.pendingObservations.set(channel, observation);
    return observation;
  }

  private async probeRelease(channel: UpdateChannel): Promise<NodeAgentReleaseObservation> {
    if (this.options.desktopBundled) return { channel, packageName: "@task-handoff/node-agent", installation: "desktop", status: "unsupported",
      currentVersion: this.options.currentRuntimeVersion(), observedAt: new Date().toISOString() };
    const target = await this.resolveTarget(channel);
    const { selection, lookup } = target;
    const base = { channel, packageName: selection.packageName, currentVersion: lookup.currentVersion };
    if (!target.support.supported) return { ...base, status: "unsupported", observedAt: new Date().toISOString() };
    try {
      const check = await discoverNodeAgentUpdate(lookup, this.releaseSource);
      const current = await this.resolveTarget(channel);
      const currentBase = { channel, packageName: current.selection.packageName, currentVersion: current.lookup.currentVersion };
      if (!current.support.supported || JSON.stringify(current.selection) !== JSON.stringify(selection)
        || current.lookup.currentVersion !== lookup.currentVersion
        || JSON.stringify(current.lookup.relatedCurrentVersions) !== JSON.stringify(lookup.relatedCurrentVersions)) {
        return { ...currentBase, status: "unknown", observedAt: new Date().toISOString() };
      }
      return {
        ...base,
        status: check.reason ? "unknown" : check.updateAvailable ? "available" : "current",
        availableVersion: check.reason ? undefined : check.availableVersion,
        observedAt: check.checkedAt,
      };
    } catch {
      return { ...base, status: "error", observedAt: new Date().toISOString() };
    }
  }

  close() {
    this.closed = true;
    for (const timer of this.releaseTimers.values()) clearTimeout(timer);
    this.releaseTimers.clear();
  }

  refreshObservedReleases() {
    for (const channel of this.observations.keys()) {
      this.observations.delete(channel);
      this.options.onReleaseObserved?.(channel);
      void this.observeRelease({ channel }).catch(() => undefined);
    }
  }

  async check(input: unknown) {
    const { channel } = UpdateCheckRequestSchema.parse(input);
    const target = await this.resolveTarget(channel);
    if (!target.support.supported) return this.unavailableTarget(target);
    const check = await checkNodeAgentUpdate({ ...target.lookup, runCommand: this.options.runCommand }, this.releaseSource);
    if (!check.updateAvailable) return check;
    const result: UpdateCheckResult = {
      ...check,
      // Compatibility for v0.0.32: keep the public field empty. The target
      // Node Agent npm package owns and validates its bundled runtime after
      // restart, so an old agent must not require a parallel release source.
      runtimeArtifacts: [],
      preflightToken: createSecret(),
    };
    this.preflights.set(result.preflightToken!, {
      result,
      relatedCurrentVersions: target.lookup.relatedCurrentVersions,
      expiresAt: Date.now() + UPDATE_PREFLIGHT_TTL_MS,
    });
    return result;
  }

  async apply(input: unknown) {
    const parsed = NodeAgentApplyUpdateRequestSchema.parse(input);
    const preflight = this.preflights.get(parsed.preflightToken);
    if (!preflight || preflight.expiresAt <= Date.now()) {
      await this.consumePreflight(parsed);
    }
    if (this.applying) this.throwAlreadyRunning();
    this.applying = true;
    try {
      const { check, selection } = await this.consumePreflight(parsed);
      if (this.options.jobs.list().some((job) => !["succeeded", "degraded", "failed"].includes(job.status))) {
        this.throwAlreadyRunning();
      }
      if (!check.supported) {
        throw Object.assign(new Error(check.reason || "The requested update is not supported."), {
          statusCode: 400,
          code: "UPDATE_UNSUPPORTED",
        });
      }
      if (!check.updateAvailable) {
        throw Object.assign(new Error(check.reason || "No update is available for the selected channel."), {
          statusCode: 409,
          code: "UPDATE_NOT_AVAILABLE",
        });
      }
      const job = this.options.jobs.create(this.options.nodeId, check);
      const { worker, packaged, expectedWorker } = resolveNodeAgentUpdateWorker(this.options.moduleDir);
      if (!worker) {
        this.options.jobs.patch(job.id, {
          status: "failed",
          rollout: { ...job.rollout, phase: "failed" },
          error: { code: "NODE_UPDATE_FAILED", message: `Update worker was not found: ${expectedWorker}`, retryable: false },
          completedAt: new Date().toISOString(),
        });
        throw Object.assign(new Error(`Node agent update worker was not found: ${expectedWorker}`), {
          statusCode: 500,
          code: "UPDATE_WORKER_NOT_FOUND",
        });
      }
      const healthUrl = process.env.TASK_HANDOFF_CONTROL_PLANE_HEALTH_URL?.trim();
      try {
        await this.options.runCommand("systemd-run", [
          "--unit", `task-handoff-update-${job.id}`,
          "--collect",
          "--property=Type=exec",
          ...(packaged && !isBunRuntime() ? [worker] : [process.execPath, worker]),
          "--job-file", this.options.jobs.records.filePath(job.id),
          "--target-version", job.toVersion,
          "--npm-command", npmCommand(),
          "--install-prefix", selection.installPrefix,
          ...(process.env.TASK_HANDOFF_NODE_AGENT_IPC_PATH?.trim()
            ? ["--node-agent-ipc-path", process.env.TASK_HANDOFF_NODE_AGENT_IPC_PATH.trim()]
            : []),
          ...(healthUrl ? ["--control-plane-health-url", healthUrl] : []),
        ]);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        this.options.jobs.patch(job.id, {
          status: "failed",
          rollout: { ...job.rollout, phase: "failed" },
          error: {
            code: "NODE_UPDATE_FAILED",
            message: `Failed to launch the node update worker: ${message}`,
            retryable: true,
          },
          completedAt: new Date().toISOString(),
        });
        throw Object.assign(new Error(`Failed to launch the node update worker: ${message}`), {
          statusCode: 500,
          code: "NODE_UPDATE_WORKER_LAUNCH_FAILED",
          cause,
        });
      }
      return await this.waitForWorkerClaim(job);
    } finally {
      this.applying = false;
    }
  }

  private async consumePreflight(input: ReturnType<typeof NodeAgentApplyUpdateRequestSchema.parse>) {
    const preflight = this.preflights.get(input.preflightToken);
    this.preflights.delete(input.preflightToken);
    if (!preflight || preflight.expiresAt <= Date.now()) {
      throw Object.assign(new Error("The update preflight is missing or expired. Check for updates again."), {
        statusCode: 409,
        code: "UPDATE_PREFLIGHT_EXPIRED",
      });
    }
    const check = preflight.result;
    const selection = await resolveNodeUpdatePackage(this.options.runCommand, this.options.moduleDir);
    const relatedCurrentVersions = this.relatedCurrentVersions(selection, this.options.currentRuntimeVersion());
    const unchanged = check.channel === input.channel
      && check.availableVersion === input.targetVersion
      && check.currentVersion === (selection.currentVersion || this.options.currentRuntimeVersion())
      && check.artifactRef?.startsWith(`npm:${selection.packageName}@`) === true
      && JSON.stringify(preflight.relatedCurrentVersions) === JSON.stringify(relatedCurrentVersions)
      && JSON.stringify(check.impact) === JSON.stringify(updateImpact(this.options.listInstances()));
    if (!unchanged) this.throwStale();
    return { check, selection };
  }

  private relatedCurrentVersions(selection: { packageName: string; relatedCurrentVersions: string[] }, currentRuntimeVersion: string) {
    return selection.packageName === "@task-handoff/server"
      ? [...new Set([...selection.relatedCurrentVersions, currentRuntimeVersion])]
      : selection.relatedCurrentVersions;
  }

  private throwStale(): never {
    throw Object.assign(new Error("The update target or affected instances changed after preflight. Check for updates again."), {
      statusCode: 409,
      code: "UPDATE_PREFLIGHT_STALE",
    });
  }

  private throwAlreadyRunning(): never {
    throw Object.assign(new Error("Another server update is already running on this node."), {
      statusCode: 409,
      code: "SERVER_UPDATE_ALREADY_RUNNING",
    });
  }

  private async waitForWorkerClaim(job: ReturnType<NodeUpdateJobs["create"]>) {
    // Compatibility for v0.0.22-v0.0.24: systemd-run could report a successful
    // exec even when the packaged worker exited before claiming the queued job.
    const timeoutMs = this.options.workerClaimTimeoutMs ?? UPDATE_WORKER_CLAIM_TIMEOUT_MS;
    const pollMs = this.options.workerClaimPollMs ?? UPDATE_WORKER_CLAIM_POLL_MS;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const current = this.options.jobs.records.get(job.id);
      if (!current) {
        throw Object.assign(new Error(`Update job ${job.id} disappeared before the worker claimed it.`), {
          statusCode: 500,
          code: "UPDATE_JOB_NOT_FOUND",
        });
      }
      if (current.status !== "queued") return current;
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.min(pollMs, deadline - Date.now()))));
    }

    const current = this.options.jobs.records.get(job.id);
    if (current?.status !== "queued") return current || job;
    this.options.jobs.patch(job.id, {
      status: "failed",
      rollout: { ...current.rollout, phase: "failed" },
      error: {
        code: "NODE_UPDATE_FAILED",
        message: "The node update worker did not claim the queued job after systemd accepted it.",
        retryable: true,
      },
      completedAt: new Date().toISOString(),
    });
    throw Object.assign(new Error("The node update worker did not start after systemd accepted the update job."), {
      statusCode: 500,
      code: "NODE_UPDATE_WORKER_START_TIMEOUT",
    });
  }
}

export function registerNodeUpdateRoutes(app: FastifyInstance, controller: NodeUpdateController, jobs: NodeUpdateJobs) {
  app.get("/api/node-agent/updates/jobs", async () => ({ data: jobs.list() }));
  app.get("/api/node-agent/updates/observation", async (request) => ({ data: controller.readObservation(request.query) }));
  app.post("/api/node-agent/updates/discover", async (request) => ({ data: await controller.observeRelease(request.body) }));
  app.post("/api/node-agent/updates/check", async (request) => ({ data: await controller.check(request.body) }));
  app.post("/api/node-agent/updates/apply", async (request, reply) => (
    reply.code(202).send({ data: await controller.apply(request.body) })
  ));
}
