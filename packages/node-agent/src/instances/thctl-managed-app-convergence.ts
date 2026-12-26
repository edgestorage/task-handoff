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
  requestTimeoutMs?: number;
  prepareTimeoutMs?: number;
};

export type ThctlManagedAppConvergenceResult =
  | "converged"
  | "installing"
  | "unsupported"
  | "unavailable"
  | "failed";

function appJob(snapshot: AppManagementSnapshot) {
  return snapshot.activeJobs.find((job) => job.appId === THCTL_APP_ID && !terminal(job));
}

function terminal(job: AppManagementJob) {
  return !["queued", "running"].includes(job.state);
}

export class ThctlManagedAppConvergence {
  private readonly desiredVersion: string;
  private readonly resolveInstanceWeb: Options["resolveInstanceWeb"];
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: Logger;
  private readonly requestTimeoutMs: number;
  private readonly prepareTimeoutMs: number;
  private readonly inFlight = new Map<string, Promise<ThctlManagedAppConvergenceResult>>();
  private readonly waiting = new Map<string, { incarnation?: string; jobId: string }>();

  constructor(options: Options) {
    this.desiredVersion = options.desiredVersion?.trim() || THCTL_INSTANCE_CLI_MANAGED_VERSION;
    this.resolveInstanceWeb = options.resolveInstanceWeb;
    this.fetchImpl = options.fetchImpl || fetch;
    this.logger = options.logger;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.prepareTimeoutMs = options.prepareTimeoutMs ?? PREPARE_TIMEOUT_MS;
  }

  async appManagementChanged(instance: ConvergenceInstance, jobId?: string) {
    await this.inFlight.get(instance.id);
    const waiting = this.waiting.get(instance.id);
    if (waiting && waiting.incarnation === instance.processIncarnationId && (!jobId || jobId === waiting.jobId)) {
      return this.start(instance, waiting.jobId);
    }
  }

  prepareForAccess(instance: ConvergenceInstance) {
    return this.start(instance);
  }

  private start(instance: ConvergenceInstance, verifyJobId?: string): Promise<ThctlManagedAppConvergenceResult> {
    const existing = this.inFlight.get(instance.id);
    if (existing) return existing;
    const promise = this.run(instance, verifyJobId).finally(() => {
      if (this.inFlight.get(instance.id) === promise) this.inFlight.delete(instance.id);
    });
    this.inFlight.set(instance.id, promise);
    return promise;
  }

  private async run(instance: ConvergenceInstance, verifyJobId?: string): Promise<ThctlManagedAppConvergenceResult> {
    if ((instance.targetStatus && instance.targetStatus !== "reachable")
      || (instance.status && !["registered", "running", "unhealthy"].includes(instance.status))
      || !instance.registrationToken) {
      return "unavailable";
    }
    this.waiting.delete(instance.id);

    try {
      const base = (await this.resolveInstanceWeb(instance)).replace(/\/+$/, "");
      let snapshot = await this.getJson(`${base}/api/apps/management`, instance.registrationToken, AppManagementSnapshotSchema);
      let app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
      if (!app) {
        return this.fail(instance.id, "THCTL_APP_NOT_DECLARED", "The instance app catalog does not declare thctl.");
      }
      if (app.state === "unsupported") {
        this.logger?.warn?.({ instanceId: instance.id, reason: app.installReason }, "managed thctl is unsupported by this instance platform");
        return "unsupported";
      }
      if (app.state === "installed" && app.version === this.desiredVersion) {
        return "converged";
      }

      const active = appJob(snapshot);
      if (active) return this.waitForNotification(instance, active);
      if (verifyJobId) {
        const completed = snapshot.recentJobs.find((job) => job.id === verifyJobId && job.appId === THCTL_APP_ID);
        return this.recordIncomplete(instance.id, completed, app);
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
          return this.fail(instance.id, "THCTL_NODE_RUNTIME_UNAVAILABLE", "The instance-private Node.js runtime is unavailable.");
        }
        if (app?.state === "installed" && app.version === this.desiredVersion) return "converged";
        const pending = appJob(snapshot);
        if (pending) return this.waitForNotification(instance, pending);
      }

      const operation = app?.state === "installed" ? "update" : "install";
      if (operation === "install" && !app?.canInstall) {
        return this.fail(instance.id, "THCTL_INSTALL_UNAVAILABLE", app?.installReason?.message || "thctl cannot be installed.");
      }
      if (operation === "update" && app?.canUpdate === false) {
        return this.fail(instance.id, "THCTL_UPDATE_UNAVAILABLE", app.updateReason?.message || "thctl cannot be updated.");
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
      if (!terminal(accepted.job)) return this.waitForNotification(instance, accepted.job);
      snapshot = await this.getJson(`${base}/api/apps/management`, instance.registrationToken, AppManagementSnapshotSchema);
      app = snapshot.apps.find((entry) => entry.id === THCTL_APP_ID);
      if (app?.state !== "installed" || app.version !== this.desiredVersion) {
        return this.recordIncomplete(instance.id, accepted.job, app);
      }
      return "converged";
    } catch (error) {
      return this.fail(
        instance.id,
        "THCTL_CONVERGENCE_FAILED",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private waitForNotification(instance: ConvergenceInstance, job: AppManagementJob) {
    this.waiting.set(instance.id, { incarnation: instance.processIncarnationId, jobId: job.id });
    return "installing" as const;
  }

  private recordIncomplete(instanceId: string, job: AppManagementJob | undefined, app: AppManagementSnapshot["apps"][number] | undefined) {
    return this.fail(instanceId, job?.error?.code || "THCTL_INSTALL_INCOMPLETE",
      job?.error?.message || `Managed thctl did not reach ${this.desiredVersion}.`,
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
    instanceId: string,
    code: string,
    message: string,
    version?: string,
  ): ThctlManagedAppConvergenceResult {
    this.logger?.warn?.({ instanceId, code, message, ...(version ? { version } : {}) }, "managed thctl preparation failed");
    return "failed";
  }
}

export { THCTL_APP_ID, THCTL_INSTANCE_CLI_MANAGED_VERSION };
