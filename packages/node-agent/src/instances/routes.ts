import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CONTROL_PLANE_PROTOCOL_VERSION,
  ControlledInstanceHeartbeatSchema,
  ControlledInstanceRegisterSchema,
  NODE_AGENT_PROTOCOL_VERSION_HEADER,
  projectInstanceWorkspace,
  type ControlledInstance,
  type ControlledInstanceHeartbeat,
  type ControlledInstanceRegister,
} from "@task-handoff/protocol/control-plane";
import { CreateNodeInstanceSchema, UpdateNodeInstanceSchema } from "../schemas.ts";
import {
  INSTANCE_DIRECTORY_PROJECTION,
  INSTANCE_BUILTIN_PROVIDERS_HEADER,
  INSTANCE_PROJECTION_HEADER,
  instanceBuiltinProvidersFromHeaders,
  projectControlledInstanceForBuiltinProviders,
  projectInstancesForConditionalGet,
  projectInstancesForBuiltinProviders,
  projectInstancesForDirectory,
} from "@task-handoff/runtime-shared/instances/fleet-projection";

const InstanceFleetQuerySchema = z.object({
  projection: z.literal("directory").optional(),
});

function instanceFleetEtag(instances: ControlledInstance[]) {
  const digest = createHash("sha256")
    .update(JSON.stringify(projectInstancesForConditionalGet(instances)))
    .digest("base64url");
  return `"${digest}"`;
}

function normalizedEtag(value: string) {
  return value.trim().replace(/^W\//, "");
}

function ifNoneMatchMatches(header: string | string[] | undefined, etag: string) {
  if (!header) return false;
  const values = Array.isArray(header) ? header : [header];
  const expected = normalizedEtag(etag);
  return values
    .flatMap((value) => value.split(","))
    .some((value) => value.trim() === "*" || normalizedEtag(value) === expected);
}

function bearerToken(headers: Record<string, unknown>) {
  const authorization = headers.authorization;
  return typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : undefined;
}

type Operations = {
  list(): ControlledInstance[];
  create(input: ReturnType<typeof CreateNodeInstanceSchema.parse>): ControlledInstance | Promise<ControlledInstance>;
  retryImageProvisioning(id: string): ControlledInstance;
  retryGitProvisioning(id: string): ControlledInstance;
  update(id: string, input: ReturnType<typeof UpdateNodeInstanceSchema.parse>): ControlledInstance;
  register(id: string, input: ControlledInstanceRegister, token?: string): ControlledInstance;
  heartbeat(id: string, input: ControlledInstanceHeartbeat, token?: string): ControlledInstance;
  sanitizeReport(id: string, report: "register" | "heartbeat", input: unknown): unknown;
  afterCreate(instance: ControlledInstance): void;
  afterImageRetry(instance: ControlledInstance): void;
  afterGitRetry(instance: ControlledInstance): void;
  afterUpdate(instance: ControlledInstance): void | Promise<void>;
  afterReport(instance: ControlledInstance, report: "register" | "heartbeat"): void;
};

export function registerInstanceManagementRoutes(app: FastifyInstance, operations: Operations) {
  app.get("/api/node-agent/instances", async (request, reply) => {
    const query = InstanceFleetQuerySchema.parse(request.query || {});
    const listed = operations.list().map(projectInstanceWorkspace);
    const directory = query.projection === INSTANCE_DIRECTORY_PROJECTION
      || request.headers[INSTANCE_PROJECTION_HEADER] === INSTANCE_DIRECTORY_PROJECTION;
    const builtinProviders = instanceBuiltinProvidersFromHeaders(request.headers);
    const instances = projectInstancesForBuiltinProviders(
      directory ? projectInstancesForDirectory(listed) : listed,
      builtinProviders,
    );
    const etag = instanceFleetEtag(instances);
    reply
      .header("etag", etag)
      .header("cache-control", "no-cache")
      .header("vary", `${INSTANCE_PROJECTION_HEADER}, ${INSTANCE_BUILTIN_PROVIDERS_HEADER}`);
    if (ifNoneMatchMatches(request.headers["if-none-match"], etag)) return reply.code(304).send();
    return { data: instances };
  });

  app.post("/api/node-agent/instances", async (request, reply) => {
    const input = CreateNodeInstanceSchema.parse(request.body);
    rejectHiddenFileAccessScope(input);
    const instance = await operations.create(input);
    operations.afterCreate(instance);
    return reply.code(201).send({
      data: projectControlledInstanceForBuiltinProviders(instance, instanceBuiltinProvidersFromHeaders(request.headers)),
    });
  });

  app.post("/api/node-agent/instances/:id/image-provisioning/retry", async (request) => {
    const instance = operations.retryImageProvisioning((request.params as { id: string }).id);
    operations.afterImageRetry(instance);
    return { data: projectControlledInstanceForBuiltinProviders(instance, instanceBuiltinProvidersFromHeaders(request.headers)) };
  });

  app.post("/api/node-agent/instances/:id/git-provisioning/retry", async (request) => {
    const instance = operations.retryGitProvisioning((request.params as { id: string }).id);
    operations.afterGitRetry(instance);
    return { data: projectControlledInstanceForBuiltinProviders(instance, instanceBuiltinProvidersFromHeaders(request.headers)) };
  });

  app.patch("/api/node-agent/instances/:id", async (request) => {
    const input = UpdateNodeInstanceSchema.parse(request.body);
    rejectHiddenFileAccessScope(input);
    const instance = operations.update(
      (request.params as { id: string }).id,
      input,
    );
    await operations.afterUpdate(instance);
    return { data: projectControlledInstanceForBuiltinProviders(instance, instanceBuiltinProvidersFromHeaders(request.headers)) };
  });

  app.post("/api/node-agent/instances/:id/register", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const payload = operations.sanitizeReport(id, "register", request.body);
    const instance = operations.register(id, ControlledInstanceRegisterSchema.parse(payload), bearerToken(request.headers));
    operations.afterReport(instance, "register");
    return reply
      .header(NODE_AGENT_PROTOCOL_VERSION_HEADER, CONTROL_PLANE_PROTOCOL_VERSION)
      .code(201)
      .send({ data: projectControlledInstanceForBuiltinProviders(instance, instanceBuiltinProvidersFromHeaders(request.headers)) });
  });

  app.post("/api/node-agent/instances/:id/heartbeat", async (request) => {
    const id = (request.params as { id: string }).id;
    const payload = operations.sanitizeReport(id, "heartbeat", request.body);
    const instance = operations.heartbeat(id, ControlledInstanceHeartbeatSchema.parse(payload), bearerToken(request.headers));
    operations.afterReport(instance, "heartbeat");
    return { data: projectControlledInstanceForBuiltinProviders(instance, instanceBuiltinProvidersFromHeaders(request.headers)) };
  });
}

function rejectHiddenFileAccessScope(input: { config?: { fileAccessScope?: { mode?: string } } }) {
  if (process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED === "1") return;
  const mode = input.config?.fileAccessScope?.mode;
  if (mode === undefined || mode === "unrestricted") return;
  throw Object.assign(new Error("Instance file access scope is not enabled for this deployment."), {
    code: "FILE_ACCESS_SCOPE_FEATURE_DISABLED",
    statusCode: 403,
  });
}
