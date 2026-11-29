import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  MiniAppAppRevisionSchema,
  MiniAppBridgeBindingSchema,
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeCancelResultSchema,
  MiniAppBridgeCatalogResultSchema,
  MiniAppBridgeCloseResultSchema,
  parseMiniAppBridgeDebugInvokeResult,
  MiniAppBridgeInvokeInputSchema,
  MiniAppBridgeInvokeResultSchema,
  MiniAppPreparedRevisionSchema,
  MiniAppPackageGcInputSchema,
  MiniAppPackageGcResultSchema,
} from "@task-handoff/protocol/mini-app-internal";
import { MiniAppProtocolError } from "@task-handoff/mini-app-protocol";
import { nodeAgentApiRoute } from "./auth";
import { MiniAppPackageError, type MiniAppPackageStore } from "../mini-apps/package-store";
import { MiniAppBridgeError, type MiniAppBridgeController } from "../mini-apps/bridge";

const MiniAppPrepareInputSchema = z
  .object({
    revision: z.number().int().positive(),
    projectPath: z.string().trim().min(1).max(4_096),
  })
  .strict();

const MiniAppBridgeRequestSchema = <T extends z.ZodType>(input: T) => z.object({ binding: MiniAppBridgeBindingSchema, input }).strict();
const MiniAppBridgeCatalogRequestSchema = z.object({ binding: MiniAppBridgeBindingSchema }).strict();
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
  if (error instanceof MiniAppBridgeError || error instanceof MiniAppPackageError) {
    return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, ...(error.path ? { path: error.path } : {}) } });
  }
  if (error instanceof MiniAppProtocolError) {
    return reply.code(error.code === "capability_denied" ? 403 : 400).send({
      error: { code: error.code, message: error.message, ...(error.path ? { path: error.path } : {}) },
    });
  }
  if (error instanceof z.ZodError) {
    return reply.code(400).send({
      error: { code: "invalid_package", message: error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; ") },
    });
  }
  return reply.code(400).send({ error: { code: "invalid_package", message: error instanceof Error ? error.message : String(error) } });
}

export function registerMiniAppRoutes(
  app: FastifyInstance,
  store: MiniAppPackageStore,
  options: {
    enabled: boolean;
    workspaceRoots: string[];
    bridge?: MiniAppBridgeController;
  },
) {
  const route = nodeAgentApiRoute({
    code: "MINI_APP_AUTH_REQUIRED",
    message: "Instance registration token is required.",
  });
  if (!options.enabled) {
    const featureDisabled = async () => ({
      error: { code: "feature_disabled", message: "Mini apps are disabled for this TaskHandoff deployment." },
    });
    app.all("/api/internal/node-agent/mini-apps", route, async (_request, reply) => reply.code(403).send(await featureDisabled()));
    app.all("/api/internal/node-agent/mini-apps/*", route, async (_request, reply) => reply.code(403).send(await featureDisabled()));
    return;
  }
  const requireBridge = () => {
    if (!options.bridge) {
      throw new MiniAppBridgeError("bridge_capability_denied", "Mini-app backend execution is unavailable.", { statusCode: 503 });
    }
    return options.bridge;
  };

  app.get<{ Params: { manifestDigest: string; frontendDigest: string } }>(
    "/api/internal/node-agent/mini-apps/manifests/:manifestDigest/frontends/:frontendDigest",
    route,
    async (request, reply) => {
    try {
      return { data: store.readFrontendDelivery(request.params.manifestDigest, request.params.frontendDigest) };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
    },
  );

  app.get<{ Params: { manifestDigest: string; frontendDigest: string; "*": string } }>(
    "/api/internal/node-agent/mini-apps/manifests/:manifestDigest/frontends/:frontendDigest/files/*",
    route,
    async (request, reply) => {
    try {
      const file = store.readFrontendFile(request.params.manifestDigest, request.params.frontendDigest, request.params["*"]);
      return reply
        .header("Cache-Control", "private, no-store")
        .header("Content-Type", file.contentType)
        .header("Content-Security-Policy", "sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .header("X-Mini-App-Manifest-Digest", request.params.manifestDigest)
        .header("X-Mini-App-Frontend-Digest", file.artifact.digest)
        .send(file.bytes);
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
    },
  );

  app.post<{ Body: unknown }>("/api/internal/node-agent/mini-apps/prepare", route, async (request, reply) => {
    try {
      const input = MiniAppPrepareInputSchema.parse(request.body);
      const projectDir = authorizedPackageDirectory(input.projectPath, options.workspaceRoots);
      const prepared = store.prepareRevision({
        revision: input.revision,
        projectDir,
      });
      return {
        data: MiniAppPreparedRevisionSchema.parse({
          appRevision: MiniAppAppRevisionSchema.parse(prepared.appRevision),
          manifest: prepared.manifest,
        }),
      };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });

  app.post<{ Body: unknown }>("/api/internal/node-agent/mini-apps/gc", route, async (request, reply) => {
    try {
      return { data: MiniAppPackageGcResultSchema.parse(store.collectGarbage(MiniAppPackageGcInputSchema.parse(request.body))) };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string }; Body: unknown }>("/api/internal/node-agent/mini-apps/:appId/bridge/sessions", route, async (request, reply) => {
    try {
      const binding = MiniAppBridgeBindingSchema.parse(request.body);
      if (binding.appId !== request.params.appId) throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
      return reply.code(201).send({ data: await requireBridge().start(binding) });
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/backend/invoke", route, async (request, reply) => {
    try {
      const body = MiniAppBridgeRequestSchema(MiniAppBridgeInvokeInputSchema).parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: MiniAppBridgeInvokeResultSchema.parse(await requireBridge().invoke(body.binding, body.input)) };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/backend/debug-invoke", route, async (request, reply) => {
    try {
      const body = MiniAppBridgeRequestSchema(MiniAppBridgeInvokeInputSchema).parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: parseMiniAppBridgeDebugInvokeResult(await requireBridge().invokeDebug(body.binding, body.input)) };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/backend/cancel", route, async (request, reply) => {
    try {
      const body = MiniAppBridgeRequestSchema(MiniAppBridgeCancelInputSchema).parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: MiniAppBridgeCancelResultSchema.parse(requireBridge().cancel(body.binding, body.input)) };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId/backend/catalog", route, async (request, reply) => {
    try {
      const body = MiniAppBridgeCatalogRequestSchema.parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: MiniAppBridgeCatalogResultSchema.parse(requireBridge().catalog(body.binding)) };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });

  app.delete<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/mini-apps/:appId/bridge/sessions/:sessionId", route, async (request, reply) => {
    try {
      const body = MiniAppBridgeCloseRequestSchema.parse(request.body || {});
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: MiniAppBridgeCloseResultSchema.parse({ closed: requireBridge().close(body.binding) }) };
    } catch (error) {
      return sendMiniAppError(reply, error);
    }
  });
}

function assertBridgePath(appId: string, sessionId: string, binding: { appId: string; sessionId: string }) {
  if (binding.appId !== appId || binding.sessionId !== sessionId) {
    throw new MiniAppBridgeError("bridge_session_not_found", "Bridge session identity does not match the requested route.");
  }
}
