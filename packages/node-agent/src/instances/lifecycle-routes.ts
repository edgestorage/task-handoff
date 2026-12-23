import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ControlledInstanceSchema,
  InstanceDeleteInputSchema,
  type ControlledInstance,
  type NodeRuntime,
} from "@task-handoff/protocol/control-plane";
import type { ExecutorContext } from "../runtimes/docker.ts";
import type { RuntimeAdapterRegistry } from "../runtimes/adapters.ts";
import type { InstanceLifecycleEvent } from "../instance-lifecycle-state.ts";
import { reportedVersion } from "../runtime-convergence.ts";
import { runtimeVersionStateForActual } from "../runtime-version-state.ts";
import { InstanceOperationGate } from "./instance-operation-gate.ts";
import { nowIso as now } from "@task-handoff/core/core/time";
import { GitWorkspaceProvisioningInputSchema, type GitWorkspaceProvisioningInput } from "@task-handoff/protocol/managed-git-credentials";
import {
  instanceBuiltinProvidersFromHeaders,
  projectControlledInstanceForBuiltinProviders,
  type InstanceBuiltinProviderConsumer,
} from "@task-handoff/runtime-shared/instances/fleet-projection";

const LifecycleRequestSchema = z.object({
  // Compatibility for v0.0.21: control planes only send this after the managed-Git capability gate.
  gitWorkspaceProvisioning: GitWorkspaceProvisioningInputSchema.optional(),
}).default({});

import type { InstanceOperationIntent, InstanceOperationRequest } from "../persistence/topology-repository.ts";

type LifecycleState = {
  requestOperation(id: string, request: InstanceOperationRequest): ControlledInstance;
  operationIntent(id: string): InstanceOperationIntent | undefined;
  requireInstance(id: string): ControlledInstance;
  requireRuntime(id: string): NodeRuntime;
  putInstance(instance: ControlledInstance): ControlledInstance;
  deleteInstance(id: string, retain: boolean): boolean;
  applyLifecycle(id: string, event: InstanceLifecycleEvent): ControlledInstance;
  context(instance: ControlledInstance, modelEnv?: Record<string, string>): ExecutorContext;
  setGitWorkspaceProvisioning(input: GitWorkspaceProvisioningInput): void;
  discardGitWorkspaceProvisioning(id: string): boolean;
  gitWorkspaceProvisioningStatus(id: string): { status: "pending" | "consumed"; operationId: string } | undefined;
};

type Convergence = {
  cancel(id: string): Promise<unknown> | undefined;
  schedule(id: string, options?: { startRequested?: boolean; resumeCancelled?: boolean }): Promise<ControlledInstance>;
};

type Hooks = {
  assertOperation?(id: string, operation: "start" | "restart" | "upgrade"): void;
  start(id: string, shouldContinue?: () => boolean, signal?: AbortSignal): Promise<ControlledInstance>;
  sync(): void;
  isManaged(instance: ControlledInstance): boolean;
  probe(instance: ControlledInstance): Promise<"reachable" | "endpoint-unreachable" | "unknown">;
  autoImport(instance: ControlledInstance): Promise<void>;
  markRestarted(id: string): void;
  allowRecovery(id: string): void;
  suppressRecovery(id: string): Promise<void>;
  forgetRecovery(id: string): void;
  completeSuppressedRecovery(id: string): void;
  deleteMetadata(id: string): void;
  retireInstanceData(id: string): void;
  revokeDebug?(id: string): void;
  releaseEnvironmentImage?(imageId: string): Promise<unknown>;
  diagnostic(data: Record<string, unknown>, message: string): void;
};

export function registerInstanceLifecycleRoutes(
  app: FastifyInstance,
  state: LifecycleState,
  adapters: RuntimeAdapterRegistry,
  convergence: Convergence,
  hooks: Hooks,
  operations = new InstanceOperationGate(),
) {
  const intentFor = (id: string) => operations.intent(id);
  const settledCancellation = (id: string) => Promise.resolve(convergence.cancel(id)).then(
    () => ({ ok: true as const }),
    (error) => ({ ok: false as const, error }),
  );
  const assertIntentCurrent = (id: string, intent: object) => {
    if (operations.isIntentCurrent(id, intent)) return;
    throw Object.assign(new Error(`Instance operation for ${id} was superseded by stop or delete.`), {
      statusCode: 409,
      code: "INSTANCE_OPERATION_SUPERSEDED",
    });
  };
  const signalFor = (id: string, intent: object) => {
    const signal = (operations as InstanceOperationGate & { signal?: (instanceId: string, operationIntent: object) => AbortSignal }).signal;
    return typeof signal === "function" ? signal.call(operations, id, intent) : undefined;
  };
  const applyGitProvisioning = (id: string, input: GitWorkspaceProvisioningInput | undefined) => {
    if (!input) return;
    if (input.instanceId !== id) {
      throw Object.assign(new Error(`Git provisioning belongs to ${input.instanceId}, not ${id}.`), {
        code: "GIT_WORKSPACE_PROVISIONING_INSTANCE_MISMATCH",
        statusCode: 409,
      });
    }
    state.setGitWorkspaceProvisioning(input);
  };
  const lifecycleResult = (
    instance: ControlledInstance,
    input?: GitWorkspaceProvisioningInput,
    consumer?: InstanceBuiltinProviderConsumer,
  ) => {
    const projected = projectControlledInstanceForBuiltinProviders(instance, consumer);
    if (!input) return projected;
    const status = state.gitWorkspaceProvisioningStatus(instance.id);
    return status?.status === "consumed" && status.operationId === input.operationId
      ? { instance: projected, gitWorkspaceProvisioningOperationId: input.operationId }
      : projected;
  };

  app.post("/api/node-agent/instances/:id/start", async (request, reply) => {
    const body = LifecycleRequestSchema.parse(request.body);
    const id = (request.params as { id: string }).id;
    const builtinProviders = instanceBuiltinProvidersFromHeaders(request.headers);
    const current = state.requireInstance(id);
    if (state.requireRuntime(current.runtimeId).type === "kubernetes") {
      hooks.assertOperation?.(id, "start");
      const previous = state.operationIntent(id);
      if (current.status === "stopping" || current.status === "deleting" || previous?.action === "delete") {
        throw Object.assign(new Error(`Instance ${id} is ${current.status}.`), { statusCode: 409, code: "INSTANCE_OPERATION_SUPERSEDED" });
      }
      applyGitProvisioning(id, body.gitWorkspaceProvisioning);
      if ((previous?.action === "start" || previous?.action === "restart") && ["starting", "registering", "registered", "running"].includes(current.status)) {
        return reply.code(current.ready ? 200 : 202).send({ data: lifecycleResult(current, body.gitWorkspaceProvisioning, builtinProviders) });
      }
      const accepted = state.requestOperation(id, { action: "start" });
      hooks.allowRecovery(id);
      hooks.sync();
      return reply.code(202).send({ data: lifecycleResult(accepted, body.gitWorkspaceProvisioning, builtinProviders) });
    }
    const intent = intentFor(id);
    return operations.run(id, async () => {
      assertIntentCurrent(id, intent);
      hooks.assertOperation?.(id, "start");
      state.requestOperation(id, { action: "start" });
      applyGitProvisioning(id, body.gitWorkspaceProvisioning);
      hooks.allowRecovery(id);
      return { data: lifecycleResult(await hooks.start(id, () => operations.isIntentCurrent(id, intent), signalFor(id, intent)), body.gitWorkspaceProvisioning, builtinProviders) };
    });
  });

  app.post("/api/node-agent/instances/:id/runtime/reconcile", async (request) => {
    const id = (request.params as { id: string }).id;
    const builtinProviders = instanceBuiltinProvidersFromHeaders(request.headers);
    LifecycleRequestSchema.parse(request.body);
    const intent = intentFor(id);
    return operations.run(id, async () => {
      assertIntentCurrent(id, intent);
      const current = state.requireInstance(id);
      hooks.assertOperation?.(id, "upgrade");
      state.putInstance(ControlledInstanceSchema.parse({
        ...current,
        ready: false,
        runtimeVersion: runtimeVersionStateForActual(reportedVersion(current)),
        updatedAt: now(),
      }));
      assertIntentCurrent(id, intent);
      const instance = await convergence.schedule(id, {
        startRequested: !["created", "stopped"].includes(current.status),
        resumeCancelled: true,
      });
      assertIntentCurrent(id, intent);
      hooks.sync();
      return { data: projectControlledInstanceForBuiltinProviders(instance, builtinProviders) };
    });
  });

  const assertRequestCurrent = (id: string, revision: number) => {
    if (state.operationIntent(id)?.requestRevision === revision) return;
    throw Object.assign(new Error(`Instance operation for ${id} was superseded.`), {
      statusCode: 409, code: "INSTANCE_OPERATION_SUPERSEDED",
    });
  };
  const stop = async (
    id: string,
    replayRevision?: number,
    consumer?: InstanceBuiltinProviderConsumer,
  ) => {
    // Persist before waiting on the operation queue: a crash after accepting stop
    // cannot leave the older start request as the recovery authority.
    const accepted = replayRevision === undefined
      ? state.requestOperation(id, { action: "stop" })
      : state.requireInstance(id);
    const revision = replayRevision ?? accepted.stateRevision;
    state.discardGitWorkspaceProvisioning(id);
    operations.invalidate(id);
    const cancellation = settledCancellation(id);
    return operations.run(id, async () => {
      assertRequestCurrent(id, revision);
      hooks.revokeDebug?.(id);
      await hooks.suppressRecovery(id);
      try {
        const outcome = await cancellation;
        if ("error" in outcome) throw outcome.error;
        const current = state.requireInstance(id);
        hooks.diagnostic({ instanceId: id, action: "stop", runtimeId: current.runtimeId }, "node instance stop requested");
        await adapters.forRuntime(state.requireRuntime(current.runtimeId)).stop(state.context(current));
        assertRequestCurrent(id, revision);
        const stored = state.applyLifecycle(id, { type: "stop-completed" });
        hooks.completeSuppressedRecovery(id);
        hooks.sync();
        return { data: projectControlledInstanceForBuiltinProviders(stored, consumer) };
      } catch (error) {
        // Keep accepted intent and stopping observation; recovery may retry this
        // operation, but must never compensate by starting the instance.
        hooks.sync();
        throw error;
      }
    });
  };
  app.post("/api/node-agent/instances/:id/stop", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const builtinProviders = instanceBuiltinProvidersFromHeaders(request.headers);
    const current = state.requireInstance(id);
    if (state.requireRuntime(current.runtimeId).type !== "kubernetes") return stop(id, undefined, builtinProviders);
    const previous = state.operationIntent(id);
    if (previous?.action === "stop" && current.status === "stopped") {
      return { data: projectControlledInstanceForBuiltinProviders(current, builtinProviders) };
    }
    if (previous?.action === "delete") {
      throw Object.assign(new Error(`Instance ${id} is being deleted.`), { statusCode: 409, code: "INSTANCE_OPERATION_SUPERSEDED" });
    }
    if (previous?.action === "stop" && current.status === "stopping") {
      return reply.code(202).send({ data: projectControlledInstanceForBuiltinProviders(current, builtinProviders) });
    }
    const accepted = state.requestOperation(id, { action: "stop" });
    state.discardGitWorkspaceProvisioning(id);
    operations.invalidate(id);
    // Interrupt any running start/upgrade immediately. The supervisor uses the
    // persisted revision to finish stopping, including across agent restarts.
    void settledCancellation(id);
    return reply.code(202).send({ data: projectControlledInstanceForBuiltinProviders(accepted, builtinProviders) });
  });

  app.post("/api/node-agent/instances/:id/restart", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const body = LifecycleRequestSchema.parse(request.body);
    const builtinProviders = instanceBuiltinProvidersFromHeaders(request.headers);
    const current = state.requireInstance(id);
    if (state.requireRuntime(current.runtimeId).type === "kubernetes") {
      hooks.assertOperation?.(id, "restart");
      const previous = state.operationIntent(id);
      if (previous?.action === "restart" && !current.ready && ["stopping", "starting", "registering", "registered", "running"].includes(current.status)) {
        applyGitProvisioning(id, body.gitWorkspaceProvisioning);
        return reply.code(202).send({ data: lifecycleResult(current, body.gitWorkspaceProvisioning, builtinProviders) });
      }
      if (current.status === "stopping" || current.status === "deleting") {
        throw Object.assign(new Error(`Instance ${id} is ${current.status}.`), { statusCode: 409, code: "INSTANCE_OPERATION_SUPERSEDED" });
      }
      applyGitProvisioning(id, body.gitWorkspaceProvisioning);
      const accepted = state.requestOperation(id, { action: "restart" });
      operations.invalidate(id);
      void settledCancellation(id);
      return reply.code(202).send({ data: lifecycleResult(accepted, body.gitWorkspaceProvisioning, builtinProviders) });
    }
    const intent = intentFor(id);
    return operations.run(id, async () => {
      assertIntentCurrent(id, intent);
      hooks.assertOperation?.(id, "restart");
      state.requestOperation(id, { action: "restart" });
      applyGitProvisioning(id, body.gitWorkspaceProvisioning);
      hooks.allowRecovery(id);
      let current = state.requireInstance(id);
      if (hooks.isManaged(current) && (!current.ready || current.runtimeVersion?.phase !== "matched")) {
        if (current.runtimeVersion?.phase === "failed") {
          current = state.putInstance(ControlledInstanceSchema.parse({
            ...current,
            runtimeVersion: runtimeVersionStateForActual(reportedVersion(current)),
            updatedAt: now(),
          }));
        }
        assertIntentCurrent(id, intent);
        const instance = await convergence.schedule(id, { startRequested: true });
        assertIntentCurrent(id, intent);
        hooks.sync();
        return { data: lifecycleResult(instance, body.gitWorkspaceProvisioning, builtinProviders) };
      }
      hooks.diagnostic({ instanceId: id, action: "restart", runtimeId: current.runtimeId, imageId: current.imageSelection?.imageId, containerName: current.runtime.containerName }, "node instance restart requested");
      const result = await adapters.forRuntime(state.requireRuntime(current.runtimeId)).restart(state.context(current));
      let stored = state.applyLifecycle(id, {
        type: "runtime-lifecycle-completed",
        baseline: current,
        observation: {
          ...result,
          target: result.target ? { ...current.target, ...result.target } : undefined,
        },
      });
      hooks.markRestarted(id);
      assertIntentCurrent(id, intent);
      const probeTarget = ControlledInstanceSchema.parse({ ...stored, updatedAt: now() });
      const targetStatus = await hooks.probe(probeTarget);
      assertIntentCurrent(id, intent);
      stored = state.applyLifecycle(id, {
        type: "runtime-lifecycle-completed",
        baseline: stored,
        observation: {
          target: { ...stored.target, status: targetStatus },
          targetStatus,
          uiAccessStatus: targetStatus,
        },
      });
      await hooks.autoImport(stored);
      hooks.sync();
      hooks.diagnostic({ instanceId: id, action: "restart", status: stored.status, connectionStatus: stored.connectionStatus, targetStatus: stored.targetStatus, targetWeb: stored.target.web, containerName: stored.runtime.containerName }, "node instance restart completed");
      return { data: lifecycleResult(stored, body.gitWorkspaceProvisioning, builtinProviders) };
    });
  });

  const remove = async (id: string, input: z.infer<typeof InstanceDeleteInputSchema>, replayRevision?: number) => {
    const accepted = replayRevision === undefined
      ? state.requestOperation(id, { action: "delete", deleteVolumes: input.deleteVolumes })
      : state.requireInstance(id);
    const revision = replayRevision ?? accepted.stateRevision;
    state.discardGitWorkspaceProvisioning(id);
    operations.invalidate(id);
    const cancellation = settledCancellation(id);
    return operations.run(id, async () => {
      assertRequestCurrent(id, revision);
      hooks.revokeDebug?.(id);
      try {
        await hooks.suppressRecovery(id);
        const cancellationOutcome = await cancellation;
        if ("error" in cancellationOutcome) throw cancellationOutcome.error;
        const authoritative = state.requireInstance(id);
        hooks.diagnostic({ instanceId: id, action: "delete", runtimeId: authoritative.runtimeId, containerName: authoritative.runtime.containerName }, "node instance delete requested");
        const result = await adapters.forRuntime(state.requireRuntime(authoritative.runtimeId)).delete(state.context(authoritative, {}), input);
        assertRequestCurrent(id, revision);
        if (!result.completed) {
          hooks.diagnostic({ instanceId: id, action: "delete", volumeResults: result.volumeResults }, "node instance delete requires retry");
          hooks.sync();
          return { data: result };
        }
        hooks.diagnostic({ instanceId: id, action: "delete" }, "node instance delete completed");
        const deleted = state.deleteInstance(id, !input.deleteVolumes && result.retainedVolumes.length > 0);
        if (deleted) {
          hooks.forgetRecovery(id);
          operations.clearIntent(id);
        }
        hooks.deleteMetadata(id);
        if (deleted) hooks.retireInstanceData(id);
        if (deleted && authoritative.environmentTemplateOrigin?.imageId && hooks.releaseEnvironmentImage) {
          await hooks.releaseEnvironmentImage(authoritative.environmentTemplateOrigin.imageId).catch((error) => {
            hooks.diagnostic({ instanceId: id, action: "release-environment-image", error: error instanceof Error ? error.message : String(error) }, "environment image cleanup deferred after instance deletion");
          });
        }
        hooks.sync();
        return { data: result };
      } catch (error) {
        hooks.sync();
        throw error;
      }
    });
  };
  app.post("/api/node-agent/instances/:id/delete", async (request) => remove(
    (request.params as { id: string }).id, InstanceDeleteInputSchema.parse(request.body),
  ));

  return {
    // Replays the captured revision and deletion policy, never mints a new
    // request from a transient status or an HTTP client's retry.
    async replay(id: string) {
      const intent = state.operationIntent(id);
      if (intent?.action === "stop") return stop(id, intent.requestRevision);
      if (intent?.action === "delete") return remove(id, { deleteVolumes: intent.deleteVolumes }, intent.requestRevision);
    },
  };
}
