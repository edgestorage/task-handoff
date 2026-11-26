import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  MiniAppAppRevisionSchema,
  MiniAppBridgeAiSessionCreateInputSchema,
  MiniAppBridgeAiSessionListInputSchema,
  MiniAppBridgeAiSessionReadInputSchema,
  MiniAppBridgeAiSessionTurnReadInputSchema,
  MiniAppBridgeBindingSchema,
  MiniAppBridgeCloseResultSchema,
  MiniAppBridgeFileReadInputSchema,
  MiniAppBridgeScriptExecuteInputSchema,
  MiniAppBridgeScriptRunInputSchema,
  MiniAppScriptRunSchema,
  MiniAppPackageGcInputSchema,
  MiniAppPackageGcResultSchema,
} from "@task-handoff/protocol/mini-app-internal";
import type { AiSessionCreateCoordinator, AiSessionRegistry } from "@task-handoff/ai-session-runtime";
import type { AiSessionTimelineItem } from "@task-handoff/protocol/ai-sessions";
import { nodeAgentApiRoute } from "./auth";
import { MiniAppPackageError, type MiniAppPackageStore } from "../mini-apps/package-store";
import { MiniAppBridgeController, MiniAppBridgeError } from "../mini-apps/bridge";
import type { MiniAppScriptRunner } from "../mini-apps/script-executor";

const MiniAppPrepareInputSchema = z.object({
  revision: z.number().int().positive(),
  frontendPath: z.string().trim().min(1).max(4_096).optional(),
  frontendDigest: z.string().trim().min(1).max(128).optional(),
  instancePath: z.string().trim().min(1).max(4_096).optional(),
  instanceDigest: z.string().trim().min(1).max(128).nullable().optional(),
}).strict();

const MiniAppBridgeStartInputSchema = MiniAppBridgeBindingSchema;
const MiniAppBridgeFileReadRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema, input: MiniAppBridgeFileReadInputSchema }).strict();
const MiniAppBridgeAiSessionListRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema, input: MiniAppBridgeAiSessionListInputSchema }).strict();
const MiniAppBridgeAiSessionReadRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema, input: MiniAppBridgeAiSessionReadInputSchema }).strict();
const MiniAppBridgeAiSessionTurnReadRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema, input: MiniAppBridgeAiSessionTurnReadInputSchema }).strict();
const MiniAppBridgeAiSessionCreateRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema, input: MiniAppBridgeAiSessionCreateInputSchema }).strict();
const MiniAppBridgeScriptExecuteRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema, input: MiniAppBridgeScriptExecuteInputSchema }).strict();
const MiniAppBridgeScriptRunRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema, input: MiniAppBridgeScriptRunInputSchema }).strict();
const MiniAppBridgeCloseRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema }).strict();

function isWithinRoot(candidate: string, root: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function authorizedPackageDirectory(input: string, workspaceRoots: string[]) {
  const resolved = path.resolve(input);
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!stat) throw new MiniAppPackageError("invalid_package", "Package source must be an accessible directory.", input);
  if (stat.isSymbolicLink()) throw new MiniAppPackageError("symlink", "Package source must not be a symbolic link.", input);
  if (!stat.isDirectory()) throw new MiniAppPackageError("invalid_package", "Package source must be a directory.", input);
  const canonical = fs.realpathSync(resolved);
  const roots = workspaceRoots.flatMap((root) => {
    try { return [fs.realpathSync(root)]; } catch { return []; }
  });
  if (!roots.some((root) => isWithinRoot(canonical, root))) {
    throw new MiniAppPackageError("unsafe_path", "Package source must stay inside an authorized instance workspace.", input);
  }
  return canonical;
}

function sendMiniAppError(reply: FastifyReply, error: unknown) {
  if (error instanceof MiniAppBridgeError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
        ...(error.path ? { path: error.path } : {}),
      },
    });
  }
  if (error instanceof MiniAppPackageError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
        ...(error.path ? { path: error.path } : {}),
      },
    });
  }
  if (error instanceof z.ZodError) {
    return reply.code(400).send({
      error: {
        code: "invalid_package",
        message: error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; "),
      },
    });
  }
  return reply.code(400).send({
    error: { code: "invalid_package", message: error instanceof Error ? error.message : String(error) },
  });
}

export function registerMiniAppRoutes(
  app: FastifyInstance,
  store: MiniAppPackageStore,
  options: {
    workspaceRoots: string[];
    bridge?: {
      instanceId: string;
      workspaceRoot?: string;
      aiSessions?: Pick<AiSessionRegistry, "get" | "list">;
      aiSessionCreate?: Pick<AiSessionCreateCoordinator, "create">;
      aiSessionTimeline?: { turnTimeline(sessionId: string, turnId: string): Promise<{ items: AiSessionTimelineItem[] }> };
      scriptExecution?: MiniAppScriptRunner;
    };
  },
) {
  const route = nodeAgentApiRoute({
    code: "MANAGED_INSTANCE_CONTROL_FORBIDDEN",
    message: "Instance registration token is required.",
    requireControlled: true,
  });
  const bridge = options.bridge
    ? new MiniAppBridgeController({
        instanceId: options.bridge.instanceId,
        store,
        workspaceRoot: options.bridge.workspaceRoot,
        aiSessions: options.bridge.aiSessions,
        aiSessionCreate: options.bridge.aiSessionCreate,
        aiSessionTimeline: options.bridge.aiSessionTimeline,
        scriptExecution: options.bridge.scriptExecution,
      })
    : undefined;

  const requireBridge = () => {
    if (!bridge) {
      throw new MiniAppBridgeError("bridge_capability_denied", "Mini-app Bridge is unavailable.", { statusCode: 503 });
    }
    return bridge;
  };

  app.get<{ Params: { digest: string } }>(
    "/api/internal/node-agent/mini-apps/frontends/:digest",
    route,
    async (request, reply) => {
      try {
        return { data: store.readFrontendDelivery(request.params.digest) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.get<{ Params: { digest: string; "*": string } }>(
    "/api/internal/node-agent/mini-apps/frontends/:digest/files/*",
    route,
    async (request, reply) => {
      try {
        const file = store.readFrontendFile(request.params.digest, request.params["*"]);
        return reply
          .header("Cache-Control", "private, no-store")
          .header("Content-Type", file.contentType)
          .header("Content-Security-Policy", "sandbox")
          .header("X-Content-Type-Options", "nosniff")
          .header("X-Mini-App-Frontend-Digest", file.artifact.digest)
          .send(file.bytes);
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Body: unknown }>(
    "/api/internal/node-agent/mini-apps/prepare",
    route,
    async (request, reply) => {
      try {
        const input = MiniAppPrepareInputSchema.parse(request.body);
        const frontendDir = input.frontendPath
          ? authorizedPackageDirectory(input.frontendPath, options.workspaceRoots)
          : undefined;
        const instanceDir = input.instancePath
          ? authorizedPackageDirectory(input.instancePath, options.workspaceRoots)
          : undefined;
        const prepared = store.prepareRevision({
          revision: input.revision,
          ...(frontendDir ? { frontendDir } : {}),
          ...(input.frontendDigest ? { frontendDigest: input.frontendDigest } : {}),
          ...(instanceDir ? { instanceDir } : {}),
          ...(input.instanceDigest !== undefined ? { instanceDigest: input.instanceDigest } : {}),
        });
        return { data: MiniAppAppRevisionSchema.parse(prepared.appRevision) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Body: unknown }>(
    "/api/internal/node-agent/mini-apps/gc",
    route,
    async (request, reply) => {
      try {
        return { data: MiniAppPackageGcResultSchema.parse(store.collectGarbage(MiniAppPackageGcInputSchema.parse(request.body))) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions",
    route,
    async (request, reply) => {
      try {
        const binding = MiniAppBridgeStartInputSchema.parse(request.body);
        if (binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return reply.code(201).send({ data: requireBridge().start({ ...binding, appId: request.params.appId }) });
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/files/read",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeFileReadRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: requireBridge().readFile(body.binding, body.input) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/list",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeAiSessionListRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: requireBridge().listAiSessions(body.binding, body.input) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/read",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeAiSessionReadRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: requireBridge().readAiSession(body.binding, body.input) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/turns/read",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeAiSessionTurnReadRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: await requireBridge().readAiSessionTurn(body.binding, body.input) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/create",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeAiSessionCreateRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: await requireBridge().createAiSession(body.binding, body.input) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/scripts/execute",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeScriptExecuteRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: MiniAppScriptRunSchema.parse(await requireBridge().executeScript(body.binding, body.input)) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/scripts/runs/read",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeScriptRunRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: MiniAppScriptRunSchema.parse(await requireBridge().readScriptRun(body.binding, body.input)) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/scripts/runs/cancel",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeScriptRunRequestSchema.parse(request.body);
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: MiniAppScriptRunSchema.parse(await requireBridge().cancelScriptRun(body.binding, body.input)) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );

  app.delete<{ Params: { appId: string; sessionId: string }; Body: unknown }>(
    "/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId",
    route,
    async (request, reply) => {
      try {
        const body = MiniAppBridgeCloseRequestSchema.parse(request.body || {});
        if (body.binding.sessionId !== request.params.sessionId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session was not found.");
        if (body.binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
        return { data: MiniAppBridgeCloseResultSchema.parse({ closed: requireBridge().close(body.binding) }) };
      } catch (error) {
        return sendMiniAppError(reply, error);
      }
    },
  );
}
