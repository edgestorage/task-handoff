import fs from "node:fs";
import type { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  ThMiniAppAppRevisionSchema,
  ThMiniAppBridgeBindingSchema,
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeCancelResultSchema,
  ThMiniAppBridgeCatalogResultSchema,
  ThMiniAppBridgeCloseResultSchema,
  parseThMiniAppBridgeDebugInvokeResult,
  ThMiniAppBridgeInvokeInputSchema,
  ThMiniAppBridgeInvokeResultSchema,
  ThMiniAppPreparedRevisionSchema,
  ThMiniAppPackageGcInputSchema,
  ThMiniAppPackageGcResultSchema,
} from "@task-handoff/protocol/th-mini-app-internal";
import { ThMiniAppDigestSchema, ThMiniAppProtocolError } from "@task-handoff/th-mini-app-protocol";
import { ThMiniAppInstanceAgentCancelInputSchema } from "@task-handoff/protocol/th-mini-app-widget";
import {
  TH_MINI_APP_STORE_DIGEST_HEADER,
  TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES,
  TH_MINI_APP_STORE_SIZE_HEADER,
  ThMiniAppStoreIngestResultSchema,
} from "@task-handoff/protocol/th-mini-app-store-internal";
import { nodeAgentApiRoute } from "./auth";
import { ThMiniAppPackageError, type ThMiniAppPackageStore } from "../th-mini-apps/package-store";
import { ThMiniAppBridgeError, type ThMiniAppBridgeController } from "../th-mini-apps/bridge";
import { RuntimePathError, instanceWorkspaceRoot, resolveRuntimePath } from "./runtime-path-policy";

const ThMiniAppPrepareInputSchema = z
  .object({
    revision: z.number().int().positive(),
    projectPath: z.string().trim().min(1).max(4_096),
  });

const ThMiniAppStoreIngestDigestHeaderSchema = ThMiniAppDigestSchema;
const ThMiniAppStoreIngestSizeHeaderSchema = z
  .string()
  .trim()
  .regex(/^\d+$/)
  .transform((value) => Number(value))
  .pipe(z.number().int().positive().max(TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES));

function singleHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

const ThMiniAppBridgeRequestSchema = <T extends z.ZodType>(input: T) => z.object({ binding: ThMiniAppBridgeBindingSchema, input });
const ThMiniAppBridgeCatalogRequestSchema = z.object({ binding: ThMiniAppBridgeBindingSchema });
const ThMiniAppBridgeCloseRequestSchema = z.object({ binding: ThMiniAppBridgeBindingSchema });

function authorizedPackageDirectory(input: string) {
  let resolved: string;
  try {
    resolved = resolveRuntimePath(input, { base: instanceWorkspaceRoot(), mustExist: true });
  } catch (error) {
    if (error instanceof RuntimePathError) {
      throw new ThMiniAppPackageError(error.code === "RUNTIME_PATH_SCOPE_DENIED" ? "unsafe_path" : "invalid_package", error.message, input);
    }
    throw error;
  }
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!stat) throw new ThMiniAppPackageError("invalid_package", "Package source must be an accessible directory.", input);
  if (stat.isSymbolicLink()) throw new ThMiniAppPackageError("symlink", "Package source must not be a symbolic link.", input);
  if (!stat.isDirectory()) throw new ThMiniAppPackageError("invalid_package", "Package source must be a directory.", input);
  return fs.realpathSync(resolved);
}

function sendThMiniAppError(reply: FastifyReply, error: unknown) {
  if (error instanceof ThMiniAppBridgeError || error instanceof ThMiniAppPackageError) {
    return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, ...(error.path ? { path: error.path } : {}) } });
  }
  if (error instanceof ThMiniAppProtocolError) {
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

export function registerThMiniAppRoutes(
  app: FastifyInstance,
  store: ThMiniAppPackageStore,
  options: {
    enabled: boolean;
    bridge?: ThMiniAppBridgeController;
  },
) {
  const route = nodeAgentApiRoute({
    code: "TH_MINI_APP_AUTH_REQUIRED",
    message: "Instance registration token is required.",
  });
  if (!options.enabled) {
    const featureDisabled = async () => ({
      error: { code: "feature_disabled", message: "TH Mini Apps are disabled for this TaskHandoff deployment." },
    });
    app.all("/api/internal/node-agent/th-mini-apps", route, async (_request, reply) => reply.code(403).send(await featureDisabled()));
    app.all("/api/internal/node-agent/th-mini-apps/*", route, async (_request, reply) => reply.code(403).send(await featureDisabled()));
    return;
  }
  const requireBridge = () => {
    if (!options.bridge) {
      throw new ThMiniAppBridgeError("bridge_capability_denied", "TH Mini App backend execution is unavailable.", { statusCode: 503 });
    }
    return options.bridge;
  };

  app.post("/api/internal/node-agent/th-mini-apps/agent/invoke", route, async (request, reply) => {
    try {
      return { data: await requireBridge().invokeAgentTool(request.body, request.signal) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Body: Readable }>(
    "/api/internal/node-agent/th-mini-apps/store/ingest",
    { ...route, bodyLimit: TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES },
    async (request, reply) => {
      try {
        if (!request.body || typeof (request.body as Readable).pipe !== "function") {
          throw new ThMiniAppPackageError("invalid_package", "Package archive stream is required.");
        }
        const digest = ThMiniAppStoreIngestDigestHeaderSchema.parse(
          singleHeader(request.headers[TH_MINI_APP_STORE_DIGEST_HEADER]),
        );
        const sizeBytes = ThMiniAppStoreIngestSizeHeaderSchema.parse(
          singleHeader(request.headers[TH_MINI_APP_STORE_SIZE_HEADER]),
        );
        const result = await store.ingestArchive(request.body, { digest, sizeBytes });
        return { data: ThMiniAppStoreIngestResultSchema.parse(result) };
      } catch (error) {
        return sendThMiniAppError(reply, error);
      }
    },
  );

  app.post("/api/internal/node-agent/th-mini-apps/agent/cancel", route, async (request, reply) => {
    try {
      const input = ThMiniAppInstanceAgentCancelInputSchema.parse(request.body);
      return { data: requireBridge().cancelAgentTool(input) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.get<{ Params: { manifestDigest: string; frontendDigest: string } }>(
    "/api/internal/node-agent/th-mini-apps/manifests/:manifestDigest/frontends/:frontendDigest",
    route,
    async (request, reply) => {
    try {
      return { data: store.readFrontendDelivery(request.params.manifestDigest, request.params.frontendDigest) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
    },
  );

  app.get<{ Params: { manifestDigest: string; frontendDigest: string; "*": string } }>(
    "/api/internal/node-agent/th-mini-apps/manifests/:manifestDigest/frontends/:frontendDigest/files/*",
    route,
    async (request, reply) => {
    try {
      const file = store.readFrontendFile(request.params.manifestDigest, request.params.frontendDigest, request.params["*"]);
      return reply
        .header("Cache-Control", "private, no-store")
        .header("Content-Type", file.contentType)
        .header("Content-Security-Policy", "sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .header("X-TH-Mini-App-Manifest-Digest", request.params.manifestDigest)
        .header("X-TH-Mini-App-Frontend-Digest", file.artifact.digest)
        .send(file.bytes);
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
    },
  );

  app.post<{ Body: unknown }>("/api/internal/node-agent/th-mini-apps/prepare", route, async (request, reply) => {
    try {
      const input = ThMiniAppPrepareInputSchema.parse(request.body);
      const projectDir = authorizedPackageDirectory(input.projectPath);
      const prepared = store.prepareRevision({
        revision: input.revision,
        projectDir,
      });
      return {
        data: ThMiniAppPreparedRevisionSchema.parse({
          appRevision: ThMiniAppAppRevisionSchema.parse(prepared.appRevision),
          projectDigest: prepared.projectDigest,
          manifest: prepared.manifest,
        }),
      };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Body: unknown }>("/api/internal/node-agent/th-mini-apps/project", route, async (request, reply) => {
    try {
      const { projectDigest, workspace } = z.object({ projectDigest: ThMiniAppDigestSchema, workspace: z.string().min(1).optional() }).parse(request.body);
      if (workspace) return { data: { projectPath: store.checkoutProject(projectDigest, authorizedPackageDirectory(workspace)) } };
      store.verifyProject(projectDigest);
      return { data: { verified: true } };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Body: unknown }>("/api/internal/node-agent/th-mini-apps/gc", route, async (request, reply) => {
    try {
      return { data: ThMiniAppPackageGcResultSchema.parse(store.collectGarbage(ThMiniAppPackageGcInputSchema.parse(request.body))) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string }; Body: unknown }>("/api/internal/node-agent/th-mini-apps/:appId/bridge/sessions", route, async (request, reply) => {
    try {
      const binding = ThMiniAppBridgeBindingSchema.parse(request.body);
      if (binding.appId !== request.params.appId) throw new ThMiniAppBridgeError("bridge_session_not_found", "Bridge session App does not match the requested App.");
      return reply.code(201).send({ data: await requireBridge().start(binding) });
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/invoke", route, async (request, reply) => {
    try {
      const body = ThMiniAppBridgeRequestSchema(ThMiniAppBridgeInvokeInputSchema).parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: ThMiniAppBridgeInvokeResultSchema.parse(await requireBridge().invoke(body.binding, body.input)) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/debug-invoke", route, async (request, reply) => {
    try {
      const body = ThMiniAppBridgeRequestSchema(ThMiniAppBridgeInvokeInputSchema).parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: parseThMiniAppBridgeDebugInvokeResult(await requireBridge().invokeDebug(body.binding, body.input)) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/cancel", route, async (request, reply) => {
    try {
      const body = ThMiniAppBridgeRequestSchema(ThMiniAppBridgeCancelInputSchema).parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: ThMiniAppBridgeCancelResultSchema.parse(requireBridge().cancel(body.binding, body.input)) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.post<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/catalog", route, async (request, reply) => {
    try {
      const body = ThMiniAppBridgeCatalogRequestSchema.parse(request.body);
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: ThMiniAppBridgeCatalogResultSchema.parse(requireBridge().catalog(body.binding)) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });

  app.delete<{ Params: { appId: string; sessionId: string }; Body: unknown }>("/api/internal/node-agent/th-mini-apps/:appId/bridge/sessions/:sessionId", route, async (request, reply) => {
    try {
      const body = ThMiniAppBridgeCloseRequestSchema.parse(request.body || {});
      assertBridgePath(request.params.appId, request.params.sessionId, body.binding);
      return { data: ThMiniAppBridgeCloseResultSchema.parse({ closed: requireBridge().close(body.binding) }) };
    } catch (error) {
      return sendThMiniAppError(reply, error);
    }
  });
}

function assertBridgePath(appId: string, sessionId: string, binding: { appId: string; sessionId: string }) {
  if (binding.appId !== appId || binding.sessionId !== sessionId) {
    throw new ThMiniAppBridgeError("bridge_session_not_found", "Bridge session identity does not match the requested route.");
  }
}
