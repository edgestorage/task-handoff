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
  requestTimeoutMs?: number;
  prepareTimeoutMs?: number;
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
  return snapshot.activeJobs.find((job) => job.appId === THCTL_APP_ID && !terminal(job));
}

function terminal(job: AppManagementJob) {
  return !["queued", "running"].includes(job.state);
}

/**
 * Converges the exact managed thctl package in an already-running instance.
 * It is driven by instance reports and app-management events, never by an execution
 * request, and it never falls back to the host command or another app id.
 */
export class ThctlManagedAppConvergence {
  private readonly desiredVersion: string;
  private readonly resolveInstanceWeb: Options["resolveInstanceWeb"];
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: Logger;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly prepareTimeoutMs: number;
  private readonly failureCooldownMs: number;
  private readonly inFlight = new Map<string, Promise<ThctlManagedAppConvergenceResult>>();
  private readonly waiting = new Map<string, { incarnation?: string; jobId: string; submitted: boolean }>();
  private readonly converged = new Set<string>();
  private readonly failures = new Map<string, { at: number; code: string }>();

  constructor(options: Options) {
    this.desiredVersion = options.desiredVersion?.trim() || THCTL_INSTANCE_CLI_MANAGED_VERSION;
    this.resolveInstanceWeb = options.resolveInstanceWeb;
    this.fetchImpl = options.fetchImpl || fetch;
    this.logger = options.logger;
    this.now = options.now || Date.now;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.prepareTimeoutMs = options.prepareTimeoutMs ?? PREPARE_TIMEOUT_MS;
    this.failureCooldownMs = options.failureCooldownMs ?? FAILURE_COOLDOWN_MS;
  }

  async appManagementChanged(instance: ConvergenceInstance, jobId?: string) {
    await this.inFlight.get(instance.id);
    const waiting = this.waiting.get(instance.id);
    if (waiting && waiting.incarnation === instance.processIncarnationId && (!jobId || jobId === waiting.jobId)) {
      return this.converge(instance, true);
    }
  }

  converge(instance: ConvergenceInstance, refreshWaiting = false): Promise<ThctlManagedAppConvergenceResult> {
    const existing = this.inFlight.get(instance.id);
    if (existing) return existing;
    const promise = this.run(instance, refreshWaiting).finally(() => {
      if (this.inFlight.get(instance.id) === promise) this.inFlight.delete(instance.id);
    });
    this.inFlight.set(instance.id, promise);
    return promise;
  }

  private async run(instance: ConvergenceInstance, refreshWaiting: boolean): Promise<ThctlManagedAppConvergenceResult> {
    if ((instance.targetStatus && instance.targetStatus !== "reachable")
      || (instance.status && !["registered", "running", "unhealthy"].includes(instance.status))
      || !instance.registrationToken) {
      return "unavailable";
    }
    const convergenceKey = `${instance.id}:${instance.processIncarnationId || "unknown"}:${this.desiredVersion}`;
    if (this.converged.has(convergenceKey)) return "converged";
    const failure = this.failures.get(convergenceKey);
    if (failure && this.now() < failure.at + this.failureCooldownMs) return "deferred";
    const previous = this.waiting.get(instance.id);
    const waiting = previous && previous.incarnation === instance.processIncarnationId ? previous : undefined;
    if (waiting && !refreshWaiting) return "installing";
    this.waiting.delete(instance.id);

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
        return this.recordConverged(convergenceKey);
      }

      const active = appJob(snapshot);
      if (active) return this.waitForNotification(instance, active, waiting?.jobId === active.id && waiting.submitted);
      const completed = waiting && snapshot.recentJobs.find((job) => job.id === waiting.jobId && job.appId === THCTL_APP_ID);
      if (completed && (completed.state !== "succeeded" || waiting?.submitted)) {
        return this.recordIncomplete(convergenceKey, instance.id, completed, app);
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
      if (!terminal(accepted.job)) return this.waitForNotification(instance, accepted.job, true);
      snapshot = await this.getJson(`${base}/api/apps/management`, instance.registrationToken, AppManagementSnapshotSchema);
      app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
      if (app?.state !== "installed" || app.version !== this.desiredVersion) {
        return this.recordIncomplete(convergenceKey, instance.id, accepted.job, app);
      }
      return this.recordConverged(convergenceKey);
    } catch (error) {
      return this.fail(
        convergenceKey,
        instance.id,
        "THCTL_CONVERGENCE_FAILED",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private waitForNotification(instance: ConvergenceInstance, job: AppManagementJob, submitted: boolean) {
    this.waiting.set(instance.id, { incarnation: instance.processIncarnationId, jobId: job.id, submitted });
    return "installing" as const;
  }

  private recordConverged(key: string) {
    this.converged.add(key);
    this.failures.delete(key);
    return "converged" as const;
  }

  private recordIncomplete(key: string, instanceId: string, job: AppManagementJob, app: AppManagementSnapshot["apps"][number] | undefined) {
    return this.fail(key, instanceId, job.error?.code || "THCTL_INSTALL_INCOMPLETE",
      job.error?.message || `The managed thctl ${job.operation} job ${job.state} without reaching ${this.desiredVersion}.`,
      app?.version || app?.state);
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
