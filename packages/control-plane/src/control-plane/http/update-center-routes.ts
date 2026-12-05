import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ControlPlaneUpdateCenter } from "../updates/center.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import { can } from "../auth/authorization.ts";
import { UPDATE_CENTER_DISABLED } from "@task-handoff/protocol/update-center";

const PageQuery = z.object({ after: z.string().min(1).optional(), focus: z.string().min(1).optional() }).strict();
const DeltaQuery = z.object({ streamId: z.string().min(1), revision: z.coerce.number().int().nonnegative() }).strict();

function actorForCenter(request: FastifyRequest) {
  const actor = controlPlaneRequestActor(request);
  if (actor && (can(actor, "read", { type: "node" }) || can(actor, "read", { type: "instance" }))) return actor;
  throw Object.assign(new Error("Update targets are not visible."), { statusCode: 403, code: "UPDATE_CENTER_FORBIDDEN" });
}

export function registerUpdateCenterRoutes(app: FastifyInstance, center?: ControlPlaneUpdateCenter) {
  if (!center) {
    app.get("/api/update-center", async (_request, reply) => reply.code(404).send({ error: { code: UPDATE_CENTER_DISABLED, message: "Update Center is disabled." } }));
    return;
  }
  app.get("/api/update-center", async (request) => ({ data: center.summary(actorForCenter(request)) }));
  app.get("/api/update-center/targets", async (request) => {
    const { after, focus } = PageQuery.parse(request.query);
    return { data: center.page(actorForCenter(request), after, focus) };
  });
  app.get("/api/update-center/delta", async (request) => ({ data: center.delta(actorForCenter(request), DeltaQuery.parse(request.query)) }));
  app.post("/api/update-center/check", async (request) => {
    await center.checkAll(actorForCenter(request));
    return { data: { checked: true } };
  });
}
