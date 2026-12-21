import { isDeepStrictEqual } from "node:util";
import {
  ControlledInstanceSchema,
  RuntimeConvergenceErrorSchema,
  type ControlledInstance,
  type RuntimeConvergenceError,
  type RuntimeVersionState,
} from "@task-handoff/protocol/control-plane";

type ConvergenceStore = {
  get(id: string): ControlledInstance | undefined;
  put(instance: ControlledInstance): ControlledInstance;
};

export type RuntimeConvergenceHooks = {
  canConverge?(instance: ControlledInstance): boolean;
  isInstalled?(instance: ControlledInstance, desiredVersion: string): Promise<boolean>;
  /** Reports whether the runtime is alive; a stopped runtime has nothing to drain. */
  isRuntimeRunning?(instance: ControlledInstance): Promise<boolean> | boolean;
  beginDrain?(instance: ControlledInstance): Promise<boolean | void> | boolean | void;
  onDrainSkipped?(instance: ControlledInstance): Promise<void> | void;
  endDrain?(instance: ControlledInstance): Promise<void> | void;
  install(instance: ControlledInstance, desiredVersion: string): Promise<void>;
  restart(instance: ControlledInstance): Promise<void>;
  onForcedDrain?(instance: ControlledInstance): Promise<void> | void;
};

export type RuntimeConvergenceOptions = {
  drainTimeoutMs?: number;
  drainRequestRetryMs?: number;
  verificationTimeoutMs?: number;
  pollIntervalMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  now?: () => Date;
  delay?: (milliseconds: number) => Promise<void>;
};

export class RuntimeConvergenceCoordinator {
  private readonly store: ConvergenceStore;
  private readonly desiredVersion: () => string;
  private readonly hooks: RuntimeConvergenceHooks;
  private readonly inFlight = new Map<string, Promise<ControlledInstance>>();
  private readonly requests = new Map<string, { startRequested: boolean; resumeCancelled: boolean }>();
  private readonly cancelled = new Set<string>();
  private readonly now: () => Date;
  private readonly delay: (milliseconds: number) => Promise<void>;
  private readonly drainTimeoutMs: number;
  private readonly drainRequestRetryMs: number;
  private readonly verificationTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;

  constructor(
    store: ConvergenceStore,
    desiredVersion: () => string,
    hooks: RuntimeConvergenceHooks,
    options: RuntimeConvergenceOptions = {},
  ) {
    this.store = store;
    this.desiredVersion = desiredVersion;
    this.hooks = hooks;
    this.now = options.now || (() => new Date());
    this.delay = options.delay || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.drainTimeoutMs = options.drainTimeoutMs ?? 5 * 60_000;
    this.drainRequestRetryMs = positiveNumber(options.drainRequestRetryMs ?? 1_000, "drainRequestRetryMs");
    this.verificationTimeoutMs = options.verificationTimeoutMs ?? 60_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.maxAttempts = positiveInteger(options.maxAttempts ?? 3, "maxAttempts");
    this.retryBaseDelayMs = nonnegativeNumber(options.retryBaseDelayMs ?? 1_000, "retryBaseDelayMs");
    this.retryMaxDelayMs = nonnegativeNumber(options.retryMaxDelayMs ?? 30_000, "retryMaxDelayMs");
  }

  schedule(instanceId: string, options: { startRequested?: boolean; resumeCancelled?: boolean } = {}) {
    const request = this.requests.get(instanceId) || { startRequested: false, resumeCancelled: false };
    request.startRequested ||= options.startRequested === true;
    request.resumeCancelled ||= options.resumeCancelled === true || options.startRequested === true;
    if (request.resumeCancelled) this.cancelled.delete(instanceId);
    this.requests.set(instanceId, request);
    const existing = this.inFlight.get(instanceId);
    if (existing) return existing;
    // Start in a microtask so concurrent callers can merge stronger intent (notably
    // startRequested) before a stopped instance is classified as pending-only.
    const running = Promise.resolve()
      .then(() => this.reconcile(instanceId, request))
      .finally(() => {
        this.inFlight.delete(instanceId);
        this.requests.delete(instanceId);
      });
    this.inFlight.set(instanceId, running);
    return running;
  }

  isRunning(instanceId: string) {
    return this.inFlight.has(instanceId);
  }

  cancel(instanceId: string) {
    this.cancelled.add(instanceId);
    return this.inFlight.get(instanceId);
  }

  private paused(instanceId: string) {
    return this.cancelled.has(instanceId) || this.hooks.canConverge?.(this.requireInstance(instanceId)) === false;
  }

  private inspectionSuperseded(before: ControlledInstance, current: ControlledInstance, desiredVersion: string) {
    return this.paused(current.id) || this.desiredVersion() !== desiredVersion
      || reportedVersion(current) !== reportedVersion(before) || isStopped(current) !== isStopped(before);
  }

  private async reconcile(instanceId: string, options: { startRequested: boolean; resumeCancelled: boolean }) {
    let instance = this.requireInstance(instanceId);
    const desiredVersion = this.desiredVersion();
    if (this.paused(instanceId)) {
      return this.storePhase(instance, "pending");
    }
    if (instanceImagePreparationPending(instance)) {
      return this.storePhase(instance, "pending");
    }
    const sameRollout = instance.runtimeVersion?.desiredVersion === desiredVersion;
    const retryWaitMs = sameRollout && !options.startRequested && !isStopped(instance)
      ? this.remainingRetryDelayMs(instance.runtimeVersion)
      : 0;
    if (retryWaitMs > 0) {
      await this.delay(retryWaitMs);
      instance = this.requireInstance(instanceId);
      if (this.paused(instanceId)) return this.storePhase(instance, "pending");
    }

    const actualVersion = reportedVersion(instance);
    const desiredReleaseInstalled = actualVersion === desiredVersion
      ? await this.hooks.isInstalled?.(instance, desiredVersion) ?? true
      : false;
    const inspected = this.requireInstance(instanceId);
    if (this.inspectionSuperseded(instance, inspected, desiredVersion)) return this.storePhase(inspected, "pending");
    instance = inspected;
    if (actualVersion === desiredVersion && desiredReleaseInstalled) {
      return this.storeState(instance, {
        desiredVersion,
        actualVersion,
        phase: "matched",
        attempt: instance.runtimeVersion?.attempt || 0,
        matchedAt: this.timestamp(),
      }, !isStopped(instance) && instance.health !== "failed");
    }

    instance = this.storeState(instance, mismatchState(instance, desiredVersion, actualVersion, desiredReleaseInstalled));
    if (isStopped(instance) && !options.startRequested) return instance;

    let drainStarted = false;
    let batchAttempts = 0;
    try {
      while (batchAttempts < this.maxAttempts) {
        if (this.paused(instanceId)) return this.storePhase(this.requireInstance(instanceId), "pending");
        let failure: RuntimeConvergenceError;
        try {
          instance = this.requireInstance(instanceId);
          if (hasRegisteredRuntime(instance)) {
            instance = this.storePhase(instance, "draining");
            if (!await this.runtimeIsRunning(instance)) {
              // A stopped runtime cannot drain and already stopped its work; waiting
              // for the drain deadline here only delays the restart that recovers it.
              await this.hooks.onDrainSkipped?.(instance);
            } else {
              const drainDeadline = this.now().getTime() + this.drainTimeoutMs;
              let drainAccepted = false;
              while (!drainAccepted) {
                if (this.paused(instanceId)) return this.storePhase(this.requireInstance(instanceId), "pending");
                drainAccepted = await this.hooks.beginDrain?.(instance) !== false;
                if (drainAccepted) {
                  drainStarted = true;
                  break;
                }
                if (this.paused(instanceId)) return this.storePhase(this.requireInstance(instanceId), "pending");
                const remainingMs = drainDeadline - this.now().getTime();
                if (remainingMs <= 0) break;
                await this.delay(Math.min(this.drainRequestRetryMs, remainingMs));
                instance = this.requireInstance(instanceId);
              }
              instance = this.requireInstance(instanceId);
              if (!drainAccepted || hasActiveWork(instance)) {
                const remainingMs = Math.max(0, drainDeadline - this.now().getTime());
                const drained = drainAccepted
                  && await this.waitUntil(instanceId, remainingMs, (candidate) => !hasActiveWork(candidate));
                instance = this.requireInstance(instanceId);
                if (!drained) {
                  if (this.paused(instanceId)) return this.storePhase(instance, "pending");
                  await this.hooks.onForcedDrain?.(instance);
                }
              }
            }
          }

          if (this.paused(instanceId)) return this.storePhase(this.requireInstance(instanceId), "pending");
          instance = this.storePhase(this.requireInstance(instanceId), "installing", true);
          batchAttempts += 1;
          await this.hooks.install(instance, desiredVersion);

          if (this.paused(instanceId) || (isStopped(this.requireInstance(instanceId)) && !options.startRequested)) {
            return this.storePhase(this.requireInstance(instanceId), "pending");
          }

          instance = this.storePhase(this.requireInstance(instanceId), "restarting");
          await this.hooks.restart(instance);
          if (this.paused(instanceId)) return this.storePhase(this.requireInstance(instanceId), "pending");

          instance = this.storePhase(this.requireInstance(instanceId), "verifying");
          const verified = await this.waitUntil(instanceId, this.verificationTimeoutMs, (candidate) => reportedVersion(candidate) === desiredVersion);
          if (this.paused(instanceId)) return this.storePhase(this.requireInstance(instanceId), "pending");
          if (!verified) {
            throw convergenceError(
              "INSTANCE_RUNTIME_VERIFICATION_FAILED",
              `Instance ${instanceId} did not register controlled-instance ${desiredVersion} after restart.`,
              desiredVersion,
              reportedVersion(this.requireInstance(instanceId)),
              true,
            );
          }
          const candidate = this.requireInstance(instanceId);
          const installed = await this.hooks.isInstalled?.(candidate, desiredVersion) ?? true;
          const verifiedInstance = this.requireInstance(instanceId);
          if (this.inspectionSuperseded(candidate, verifiedInstance, desiredVersion) || reportedVersion(verifiedInstance) !== desiredVersion) {
            return this.storePhase(verifiedInstance, "pending");
          }
          if (!installed) {
            throw convergenceError(
              "INSTANCE_RUNTIME_VERIFICATION_FAILED",
              `Instance ${instanceId} reported controlled-instance ${desiredVersion}, but its active runtime release is missing.`,
              desiredVersion,
              reportedVersion(verifiedInstance),
              true,
            );
          }
          return this.storeState(verifiedInstance, {
            desiredVersion,
            actualVersion: desiredVersion,
            phase: "matched",
            attempt: verifiedInstance.runtimeVersion?.attempt || 1,
            matchedAt: this.timestamp(),
          }, !isStopped(verifiedInstance) && verifiedInstance.health !== "failed");
        } catch (error) {
          if (this.paused(instanceId)) return this.storePhase(this.requireInstance(instanceId), "pending");
          failure = normalizeConvergenceError(error, desiredVersion, reportedVersion(this.store.get(instanceId)));
        }

        instance = this.requireInstance(instanceId);
        const attempt = instance.runtimeVersion?.attempt || 1;
        if (!failure.retryable || batchAttempts >= this.maxAttempts) {
          return this.storeBatchFailure(instance, desiredVersion,
            attempt >= this.maxAttempts && failure.retryable
              ? pausedError(desiredVersion, reportedVersion(instance), this.maxAttempts, failure)
              : failure);
        }

        instance = this.storeState(instance, {
          desiredVersion,
          ...(reportedVersion(instance) ? { actualVersion: reportedVersion(instance) } : {}),
          phase: "pending",
          attempt,
          lastAttemptAt: this.timestamp(),
          error: failure,
        });
        await this.delay(this.retryDelayMs(attempt));
      }

      return this.storeBatchFailure(instance, desiredVersion, pausedError(
        desiredVersion,
        reportedVersion(instance),
        this.maxAttempts,
        instance.runtimeVersion?.error,
      ));
    } finally {
      if (drainStarted) await this.hooks.endDrain?.(this.requireInstance(instanceId));
    }
  }

  private storeBatchFailure(instance: ControlledInstance, desiredVersion: string, error: RuntimeConvergenceError) {
    const actualVersion = reportedVersion(instance);
    return this.storeState(instance, {
      desiredVersion,
      ...(actualVersion ? { actualVersion } : {}),
      phase: "pending",
      attempt: instance.runtimeVersion?.attempt || 0,
      lastAttemptAt: this.timestamp(),
      error,
    });
  }

  private retryDelayMs(failedAttempt: number) {
    return Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * (2 ** Math.max(0, failedAttempt - 1)));
  }

  private async runtimeIsRunning(instance: ControlledInstance) {
    if (!this.hooks.isRuntimeRunning) return true;
    try {
      return await this.hooks.isRuntimeRunning(instance) !== false;
    } catch {
      // An unknown runtime state must never block convergence.
      return true;
    }
  }

  private remainingRetryDelayMs(runtimeVersion: RuntimeVersionState | undefined) {
    if (!runtimeVersion?.error || !runtimeVersion.lastAttemptAt) return 0;
    const lastAttemptAt = Date.parse(runtimeVersion.lastAttemptAt);
    if (!Number.isFinite(lastAttemptAt)) return 0;
    return Math.max(0, lastAttemptAt + this.retryDelayMs(runtimeVersion.attempt || 1) - this.now().getTime());
  }

  private storePhase(instance: ControlledInstance, phase: RuntimeVersionState["phase"], incrementAttempt = false) {
    const desiredVersion = this.desiredVersion();
    const actualVersion = reportedVersion(instance);
    const previousError = instance.runtimeVersion?.desiredVersion === desiredVersion
      ? instance.runtimeVersion.error
      : undefined;
    return this.storeState(instance, {
      desiredVersion,
      ...(actualVersion ? { actualVersion } : {}),
      phase,
      attempt: (instance.runtimeVersion?.attempt || 0) + (incrementAttempt ? 1 : 0),
      lastAttemptAt: this.timestamp(),
      ...(previousError
        ? { error: previousError }
        : phase === "pending"
          ? { error: mismatchError(desiredVersion, actualVersion) }
          : {}),
    }, phase === "restarting" ? false : undefined);
  }

  private storeState(instance: ControlledInstance, runtimeVersion: RuntimeVersionState, ready?: boolean) {
    // Reconciliation crosses async install, restart, inspection, and verification
    // boundaries. Registration or heartbeat may have advanced the authoritative
    // instance state while those operations were in flight, so only project the
    // convergence fields onto the latest record instead of restoring a stale
    // lifecycle snapshot.
    const current = this.store.get(instance.id) || instance;
    // Timestamps describe transitions/attempts, not observation frequency.
    // Watch notifications and cancellation replay may re-evaluate the same
    // pending state; persisting it again creates revisions and more wakeups.
    const semanticState = (value: RuntimeVersionState | undefined) => {
      if (!value) return undefined;
      const { lastAttemptAt: _attemptTime, matchedAt: _matchTime, ...state } = value;
      return state;
    };
    if ((ready === undefined || ready === current.ready)
      && isDeepStrictEqual(semanticState(current.runtimeVersion), semanticState(runtimeVersion))) return current;
    return this.store.put(ControlledInstanceSchema.parse({
      ...current,
      runtimeVersion,
      ...(ready === undefined ? {} : { ready }),
      updatedAt: this.timestamp(),
    }));
  }

  private async waitUntil(instanceId: string, timeoutMs: number, predicate: (instance: ControlledInstance) => boolean) {
    const deadline = this.now().getTime() + timeoutMs;
    while (true) {
      const instance = this.store.get(instanceId);
      if (instance && predicate(instance)) return true;
      if (this.paused(instanceId)) return false;
      if (this.now().getTime() >= deadline) return false;
      await this.delay(Math.min(this.pollIntervalMs, Math.max(0, deadline - this.now().getTime())));
    }
  }

  private requireInstance(instanceId: string) {
    const instance = this.store.get(instanceId);
    if (!instance) throw new Error(`Instance ${instanceId} was removed during runtime reconciliation.`);
    return instance;
  }

  private timestamp() {
    return this.now().toISOString();
  }
}

export function reportedVersion(instance: ControlledInstance | undefined) {
  return instance?.build?.packageVersion || instance?.instanceVersion;
}

export function hasActiveWork(instance: ControlledInstance) {
  return instance.apps.runningCount > 0 || instance.aiSessions.runningCount > 0;
}

function hasRegisteredRuntime(instance: ControlledInstance) {
  // A fresh managed container has no runtime to admit work or drain. Older
  // registered runtimes retain at least one of these authoritative signals.
  return Boolean(reportedVersion(instance))
    || instance.connectionStatus === "online"
    || instance.agentStatus === "online"
    || hasActiveWork(instance);
}

export function instanceImagePreparationPending(instance: Pick<ControlledInstance, "imageProvisioning">) {
  return Boolean(instance.imageProvisioning && instance.imageProvisioning.phase !== "ready");
}

/**
 * Git workspace materialization is preparation, not a runtime lifecycle step:
 * the instance cannot start, converge, or count as restored until the clone
 * reaches a terminal phase.
 */
export function instanceGitPreparationPending(instance: Pick<ControlledInstance, "workspace">) {
  const provisioning = instance.workspace?.gitProvisioning;
  return Boolean(provisioning && provisioning.phase !== "ready");
}

function isStopped(instance: ControlledInstance) {
  return ["created", "stopped", "failed"].includes(instance.status);
}

function mismatchState(instance: ControlledInstance, desiredVersion: string, actualVersion?: string, desiredReleaseInstalled = false): RuntimeVersionState {
  const previous = instance.runtimeVersion;
  const sameRollout = previous?.desiredVersion === desiredVersion && previous.phase !== "matched";
  const resumableAttempt = sameRollout ? previous.attempt : 0;
  const previousError = sameRollout ? previous.error : undefined;
  return {
    desiredVersion,
    ...(actualVersion ? { actualVersion } : {}),
    phase: "pending",
    attempt: resumableAttempt,
    error: previousError || (actualVersion === desiredVersion && !desiredReleaseInstalled
      ? convergenceError(
        "INSTANCE_RUNTIME_VERIFICATION_FAILED",
        `Controlled-instance ${desiredVersion} is running, but the active runtime artifact does not match the desired release identity.`,
        desiredVersion,
        actualVersion,
        true,
      )
      : mismatchError(desiredVersion, actualVersion)),
  };
}

function mismatchError(desiredVersion: string, actualVersion?: string): RuntimeConvergenceError {
  return convergenceError(
    "INSTANCE_RUNTIME_VERSION_MISMATCH",
    `Expected controlled-instance ${desiredVersion}, received ${actualVersion || "an unknown version"}.`,
    desiredVersion,
    actualVersion,
    true,
  );
}

function convergenceError(
  code: RuntimeConvergenceError["code"],
  message: string,
  expectedVersion: string,
  actualVersion: string | undefined,
  retryable: boolean,
): RuntimeConvergenceError {
  return { code, message, expectedVersion, ...(actualVersion ? { actualVersion } : {}), retryable };
}

function normalizeConvergenceError(error: unknown, expectedVersion: string, actualVersion?: string): RuntimeConvergenceError {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const candidate = error as { code: unknown; message: unknown; retryable?: unknown };
    const code = RuntimeConvergenceErrorSchema.shape.code.safeParse(candidate.code);
    if (code.success && typeof candidate.message === "string") {
      return convergenceError(code.data, candidate.message, expectedVersion, actualVersion, typeof candidate.retryable === "boolean" ? candidate.retryable : true);
    }
  }
  return convergenceError(
    "INSTANCE_RUNTIME_INSTALL_FAILED",
    error instanceof Error ? error.message : String(error),
    expectedVersion,
    actualVersion,
    true,
  );
}

function pausedError(
  expectedVersion: string,
  actualVersion: string | undefined,
  maxAttempts: number,
  previousError?: RuntimeConvergenceError,
): RuntimeConvergenceError {
  const detail = previousError?.message ? ` Last error: ${previousError.message}` : "";
  return convergenceError(
    previousError?.code || "INSTANCE_RUNTIME_INSTALL_FAILED",
    `Runtime convergence paused after ${maxAttempts} attempts and will retry.${detail}`,
    expectedVersion,
    actualVersion,
    true,
  );
}

function positiveInteger(value: number, name: string) {
  if (!Number.isInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer.`);
  return value;
}

function nonnegativeNumber(value: number, name: string) {
  if (!Number.isFinite(value) || value < 0) throw new TypeError(`${name} must be a nonnegative finite number.`);
  return value;
}

function positiveNumber(value: number, name: string) {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${name} must be a positive finite number.`);
  return value;
}
