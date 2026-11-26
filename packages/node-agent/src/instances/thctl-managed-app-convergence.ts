import {
  AppInstallEnvironmentUpdateResponseSchema,
  AppManagementJobResponseSchema,
  AppManagementSnapshotSchema,
  createEntityId,
  type AppManagementJob,
  type AppManagementSnapshot,
} from "@task-handoff/protocol/control-plane";
import { THCTL_INSTANCE_CLI_MANAGED_VERSION } from "@task-handoff/protocol/internal/thctl-instance-cli";

const THCTL_APP_ID = "thctl";
const REQUEST_TIMEOUT_MS = 30_000;
const PREPARE_TIMEOUT_MS = 10 * 60_000;
const JOB_POLL_INTERVAL_MS = 1_000;
const JOB_TIMEOUT_MS = 10 * 60_000;
const FAILURE_COOLDOWN_MS = 5 * 60_000;

type ConvergenceInstance = {
  id: string;
  targetStatus?: string;
  status?: string;
  registrationToken?: string;
  processIncarnationId?: string;
};

type Logger = {
  info?: (data: unknown, message?: string) => void;
  warn?: (data: unknown, message?: string) => void;
};

type Options = {
  desiredVersion?: string;
  resolveInstanceWeb: (instance: ConvergenceInstance) => Promise<string>;
  fetchImpl?: typeof fetch;
  logger?: Logger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  requestTimeoutMs?: number;
  prepareTimeoutMs?: number;
  jobPollIntervalMs?: number;
  jobTimeoutMs?: number;
  failureCooldownMs?: number;
};

export type ThctlManagedAppConvergenceResult =
  | "converged"
  | "installing"
  | "unsupported"
  | "unavailable"
  | "deferred"
  | "failed";

function appJob(snapshot: AppManagementSnapshot) {
  const app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
  const jobId = app?.activeJobId;
  if (jobId) {
    return snapshot.activeJobs.find((job) => job.id === jobId)
      || snapshot.recentJobs.find((job) => job.id === jobId);
  }
  return snapshot.activeJobs.find((job) => job.appId === THCTL_APP_ID)
    || snapshot.recentJobs.find((job) => job.appId === THCTL_APP_ID && ["queued", "running"].includes(job.state));
}

function terminal(job: AppManagementJob) {
  return !["queued", "running"].includes(job.state);
}

/**
 * Converges the exact managed thctl package in an already-running instance.
 * It is called only after register/heartbeat reports, never from an execution
 * request, and it never falls back to the host command or another app id.
 */
export class ThctlManagedAppConvergence {
  private readonly desiredVersion: string;
  private readonly resolveInstanceWeb: Options["resolveInstanceWeb"];
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: Logger;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly requestTimeoutMs: number;
  private readonly prepareTimeoutMs: number;
  private readonly jobPollIntervalMs: number;
  private readonly jobTimeoutMs: number;
  private readonly failureCooldownMs: number;
  private readonly inFlight = new Map<string, Promise<ThctlManagedAppConvergenceResult>>();
  private readonly converged = new Set<string>();
  private readonly failures = new Map<string, { at: number; code: string }>();

  constructor(options: Options) {
    this.desiredVersion = options.desiredVersion?.trim() || THCTL_INSTANCE_CLI_MANAGED_VERSION;
    this.resolveInstanceWeb = options.resolveInstanceWeb;
    this.fetchImpl = options.fetchImpl || fetch;
    this.logger = options.logger;
    this.now = options.now || Date.now;
    this.sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.prepareTimeoutMs = options.prepareTimeoutMs ?? PREPARE_TIMEOUT_MS;
    this.jobPollIntervalMs = options.jobPollIntervalMs ?? JOB_POLL_INTERVAL_MS;
    this.jobTimeoutMs = options.jobTimeoutMs ?? JOB_TIMEOUT_MS;
    this.failureCooldownMs = options.failureCooldownMs ?? FAILURE_COOLDOWN_MS;
  }

  converge(instance: ConvergenceInstance): Promise<ThctlManagedAppConvergenceResult> {
    const existing = this.inFlight.get(instance.id);
    if (existing) return existing;
    const promise = this.run(instance).finally(() => {
      if (this.inFlight.get(instance.id) === promise) this.inFlight.delete(instance.id);
    });
    this.inFlight.set(instance.id, promise);
    return promise;
  }

  private async run(instance: ConvergenceInstance): Promise<ThctlManagedAppConvergenceResult> {
    if ((instance.targetStatus && instance.targetStatus !== "reachable")
      || (instance.status && !["registered", "running", "unhealthy"].includes(instance.status))
      || !instance.registrationToken) {
      return "unavailable";
    }
    const convergenceKey = `${instance.id}:${instance.processIncarnationId || "unknown"}:${this.desiredVersion}`;
    if (this.converged.has(convergenceKey)) return "converged";
    const failure = this.failures.get(convergenceKey);
    if (failure && this.now() < failure.at + this.failureCooldownMs) return "deferred";

    try {
      const base = (await this.resolveInstanceWeb(instance)).replace(/\/+$/, "");
      let snapshot = await this.getJson(`${base}/api/apps/management`, instance.registrationToken, AppManagementSnapshotSchema);
      let app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
      if (!app) {
        return this.fail(convergenceKey, instance.id, "THCTL_APP_NOT_DECLARED", "The instance app catalog does not declare thctl.");
      }
      if (app.state === "unsupported") {
        this.logger?.warn?.({ instanceId: instance.id, reason: app.installReason }, "managed thctl is unsupported by this instance platform");
        return "unsupported";
      }
      if (app.state === "installed" && app.version === this.desiredVersion) {
        this.converged.add(convergenceKey);
        this.failures.delete(convergenceKey);
        return "converged";
      }

      const active = appJob(snapshot);
      if (active && !terminal(active)) {
        const completed = await this.waitForJob(base, instance.registrationToken, active);
        if (!completed) return "installing";
        snapshot = await this.getJson(`${base}/api/apps/management`, instance.registrationToken, AppManagementSnapshotSchema);
        app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
        if (app?.state === "installed" && app.version === this.desiredVersion) {
          this.converged.add(convergenceKey);
          this.failures.delete(convergenceKey);
          return "converged";
        }
      }

      if (snapshot.installEnvironment?.node.state !== "private") {
        await this.postJson(
          `${base}/api/apps/install-environment/prepare`,
          instance.registrationToken,
          { requirePrivateNodeRuntime: true },
          AppInstallEnvironmentUpdateResponseSchema,
          this.prepareTimeoutMs,
        );
        snapshot = await this.getJson(`${base}/api/apps/management`, instance.registrationToken, AppManagementSnapshotSchema);
        app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
        if (snapshot.installEnvironment?.node.state !== "private") {
          return this.fail(convergenceKey, instance.id, "THCTL_NODE_RUNTIME_UNAVAILABLE", "The instance-private Node.js runtime is unavailable.");
        }
      }

      const operation = app?.state === "installed" ? "update" : "install";
      if (operation === "install" && !app?.canInstall) {
        return this.fail(convergenceKey, instance.id, "THCTL_INSTALL_UNAVAILABLE", app?.installReason?.message || "thctl cannot be installed.");
      }
      if (operation === "update" && app?.canUpdate === false) {
        return this.fail(convergenceKey, instance.id, "THCTL_UPDATE_UNAVAILABLE", app.updateReason?.message || "thctl cannot be updated.");
      }
      // One-off operation correlation identity; the installed package version
      // remains the convergence authority.
      const requestId = createEntityId("thctljob");
      const accepted = await this.postJson(
        `${base}/api/apps/${encodeURIComponent(THCTL_APP_ID)}/${operation}`,
        instance.registrationToken,
        { requestId },
        AppManagementJobResponseSchema,
      );
      const completed = await this.waitForJob(base, instance.registrationToken, accepted.job);
      if (!completed) return "installing";
      snapshot = await this.getJson(`${base}/api/apps/management`, instance.registrationToken, AppManagementSnapshotSchema);
      app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
      if (app?.state !== "installed" || app.version !== this.desiredVersion) {
        return this.fail(
          convergenceKey,
          instance.id,
          "THCTL_INSTALL_INCOMPLETE",
          `The managed thctl install did not converge to ${this.desiredVersion}.`,
          app?.version || app?.state,
        );
      }
      this.converged.add(convergenceKey);
      this.failures.delete(convergenceKey);
      this.logger?.info?.({ instanceId: instance.id, version: this.desiredVersion }, "managed thctl converged");
      return "converged";
    } catch (error) {
      return this.fail(
        convergenceKey,
        instance.id,
        "THCTL_CONVERGENCE_FAILED",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async waitForJob(base: string, token: string, initial: AppManagementJob) {
    let job = initial;
    const deadline = this.now() + this.jobTimeoutMs;
    while (!terminal(job)) {
      if (this.now() >= deadline) {
        this.logger?.warn?.({ jobId: job.id, appId: job.appId }, "managed thctl install job is still running");
        return false;
      }
      await this.sleep(this.jobPollIntervalMs);
      job = (await this.getJson(
        `${base}/api/apps/jobs/${encodeURIComponent(job.id)}`,
        token,
        AppManagementJobResponseSchema,
      )).job;
    }
    if (job.state !== "succeeded") {
      throw Object.assign(new Error(job.error?.message || `Managed thctl ${job.operation} job ${job.state}.`), {
        code: job.error?.code || "THCTL_INSTALL_FAILED",
      });
    }
    return true;
  }

  private async getJson<T>(url: string, token: string, schema: { parse(value: unknown): T }): Promise<T> {
    const response = await this.fetchImpl(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!response.ok) throw new Error(`Instance app management returned HTTP ${response.status}.`);
    const envelope = await response.json() as { data?: unknown };
    return schema.parse(envelope.data);
  }

  private async postJson<T>(
    url: string,
    token: string,
    body: unknown,
    schema: { parse(value: unknown): T },
    timeoutMs = this.requestTimeoutMs,
  ): Promise<T> {
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Instance app management returned HTTP ${response.status}.`);
    const envelope = await response.json() as { data?: unknown };
    return schema.parse(envelope.data);
  }

  private fail(
    key: string,
    instanceId: string,
    code: string,
    message: string,
    version?: string,
  ): ThctlManagedAppConvergenceResult {
    this.failures.set(key, { at: this.now(), code });
    this.logger?.warn?.({ instanceId, code, message, ...(version ? { version } : {}) }, "managed thctl convergence deferred");
    return "failed";
  }
}

export { THCTL_APP_ID, THCTL_INSTANCE_CLI_MANAGED_VERSION };
