import type { NodeAgentState } from "../../state.ts";
import type { InstanceOperationGate } from "../../instances/instance-operation-gate.ts";
import type { RuntimeConvergenceCoordinator } from "../../runtime-convergence.ts";
import type { KubernetesRuntimeAdapter } from "./adapter.ts";
import type { ControlledInstance } from "@task-handoff/protocol/control-plane";

/** Watches wake reconciliation. Timers exist only for failed pending operations. */
export class KubernetesRuntimeSupervisor {
  private readonly options: {
    runtimeId: string; state: NodeAgentState; adapter: KubernetesRuntimeAdapter;
    operations: InstanceOperationGate; convergence: RuntimeConvergenceCoordinator;
    enabled(): boolean;
    desiredVersion(): string;
    replay(id: string): Promise<unknown>;
    probe(instance: ControlledInstance): Promise<ControlledInstance["targetStatus"]>;
    beforeStart?(instance: ControlledInstance): void;
    afterStart?(instance: ControlledInstance): Promise<void>;
    diagnostic(instanceId: string, error: unknown): void;
  };
  private stopped = false;
  private queued = false;
  private readonly active = new Map<string, Promise<void>>();
  private readonly retries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> }>();
  private readonly pending = new Set<string>();
  private readonly urgent = new Set<string>();
  private readonly attempts = new Map<string, number>();

  constructor(options: KubernetesRuntimeSupervisor["options"]) { this.options = options; }

  notify(instanceId?: string, explicit = false) {
    if (this.stopped) return;
    const { state, runtimeId } = this.options;
    const instances = instanceId ? [state.controlledInstances.get(instanceId)] : state.listInstances();
    for (const instance of instances) {
      if (!instance || instance.runtimeId !== runtimeId) continue;
      const id = instance.id;
      const retry = this.retries.get(id);
      if (retry && !explicit) continue;
      if (retry) {
        clearTimeout(retry.timer);
        this.retries.delete(id);
        this.attempts.delete(id);
      }
      const action = state.instanceOperationIntent(id)?.action;
      this.pending.delete(id);
      this.urgent.delete(id);
      const queue = action === "delete" || (action === "stop" && (explicit || instance.status === "stopping")) ? this.urgent : this.pending;
      queue.add(id);
    }
    this.drain();
  }

  private drain() {
    if (this.stopped || this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.stopped) return;
      for (const queue of [this.urgent, this.pending]) {
        for (const id of queue) {
          if (this.active.size >= 8) return;
          if (this.active.has(id)) continue;
          queue.delete(id);
          this.reconcile(id);
        }
      }
    });
  }

  private reconcile(id: string) {
    if (this.stopped || this.active.has(id)) return;
    const { state, adapter, operations, convergence } = this.options;
    let retry = false;
    const work = (async () => {
      try {
        const instance = state.controlledInstances.get(id);
        if (!instance) return;
        const intent = state.instanceOperationIntent(id);
        if (!intent) return; // historical ambiguity is never permission to run
        const canRun = () => !this.stopped && state.instanceOperationIntent(id)?.requestRevision === intent.requestRevision && this.options.enabled();
        if (intent.action === "stop" || intent.action === "delete") {
          if (intent.action === "delete" || !["created", "provisioning", "stopped"].includes(instance.status)
            || !['stopped', 'absent'].includes(await adapter.runtimeState(state.context(instance)))) await this.options.replay(id);
          if (intent.action === 'stop' && canRun()
            && state.requireInstance(id).runtimeVersion?.desiredVersion !== this.options.desiredVersion()) {
            await convergence.schedule(id);
          }
          return;
        }
        if (!canRun()) return;
        await operations.run(id, async () => {
          if (!canRun()) return;
          const current = state.requireInstance(id);
          const context = { ...state.context(current), signal: operations.signal(id, operations.intent(id)) };
          await adapter.syncPrivateConfig(context, true);
          if (!canRun()) return;
          await adapter.repairMissingResources(context);
          const liveness = await adapter.runtimeState(context);
          if (!canRun()) return;
          const pendingRestart = intent.action === "restart" && adapter.restartPending(context);
          // A live old release must drain through the existing coordinator;
          // start must never replace it before that boundary.
          const matched = current.runtimeVersion?.phase === 'matched'
            && current.runtimeVersion.desiredVersion === this.options.desiredVersion()
            && (current.build?.packageVersion || current.instanceVersion) === this.options.desiredVersion();
          if (liveness === "running" && !matched && !pendingRestart) {
            const result = await convergence.schedule(id, { startRequested: true, resumeCancelled: true });
            if (result.runtimeVersion?.phase === 'failed') throw new Error('Runtime convergence remains pending.');
            return;
          }
          const live = liveness === "running" && current.agentStatus === "online";
          const gitPhase = current.workspace.gitProvisioning?.phase;
          if (!live || pendingRestart || current.workspace.status !== "ready" || (gitPhase && gitPhase !== "ready")) {
            // Reattach to the live Pod to recover observations lost before they
            // were committed. Only a pending restart may replace that Pod.
            if (pendingRestart || !live) this.options.beforeStart?.(current);
            const result = pendingRestart ? await adapter.restart(context, () => {
              if (state.requireInstance(id).status === "stopping") state.applyInstanceLifecycle(id, { type: "start-requested" });
            }) : await adapter.start(context);
            if (context.signal.aborted || this.stopped) return;
            const targetStatus = await this.options.probe(current);
            if (this.stopped || state.instanceOperationIntent(id)?.requestRevision !== intent.requestRevision) return;
            state.applyInstanceLifecycle(id, { type: "runtime-lifecycle-completed", baseline: current,
              observation: live && !pendingRestart
                ? { workspace: result.workspace, targetStatus, uiAccessStatus: targetStatus }
                : { ...result, targetStatus, uiAccessStatus: targetStatus } });
            if (!live && intent.action === "start") await this.options.afterStart?.(state.requireInstance(id));
          }
          if (!canRun()) return;
          const latest = state.requireInstance(id);
          if (!latest.ready || latest.runtimeVersion?.phase !== "matched") {
            const result = await convergence.schedule(id, { startRequested: true, resumeCancelled: true });
            if (result.runtimeVersion?.phase === 'failed') throw new Error('Runtime convergence remains pending.');
          }
        });
      } catch (error) {
        if (this.stopped) return;
        this.options.diagnostic(id, error);
        retry = true;
      }
    })();
    this.active.set(id, work);
    void work.finally(() => {
      this.active.delete(id);
      if (this.stopped) return;
      if (retry && !this.urgent.has(id)) {
        this.pending.delete(id);
        const attempt = (this.attempts.get(id) ?? 0) + 1;
        this.attempts.set(id, attempt);
        const timer = setTimeout(() => {
          this.retries.delete(id); this.notify(id);
        }, Math.min(30_000, 1_000 * 2 ** Math.min(attempt - 1, 5)));
        timer.unref?.(); this.retries.set(id, { attempt, timer });
      } else {
        this.attempts.delete(id);
      }
      this.drain();
    });
  }

  async stop() {
    this.stopped = true;
    this.pending.clear(); this.urgent.clear();
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear(); this.options.adapter.close();
    await Promise.allSettled([...this.active.values()]);
  }
}
