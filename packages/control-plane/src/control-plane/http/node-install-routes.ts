import type { FastifyInstance, FastifyRequest } from "fastify";
import { NODE_INSTALL_INTENT_PATHS, NodeInstallCreateSchema, type NodeInstallTarget } from "@task-handoff/protocol/control-plane";
import { NODE_INSTALL_CLAIM_PATH } from "@task-handoff/protocol/node-install-claim";
import type { ControlPlaneActor } from "../auth/authorization.ts";
import type { NodeInstallClaims } from "../nodes/install-claims.ts";
import type { CloudNodeInstallProxy } from "../cloud-connectivity/node-install-proxy.ts";
import { PUBLIC_CONTROL_PLANE_ROUTE } from "./auth-boundary.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import { IdParamsSchema } from "./route-params.ts";

type Options = {
  claims: NodeInstallClaims;
  refresh(request: FastifyRequest): Promise<ControlPlaneActor | undefined>;
  joined(nodeId: string): void;
};

function subscriptionCloseCode(error: unknown) {
  const status = error && typeof error === "object" && "statusCode" in error ? error.statusCode : undefined;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 429 ? 1008 : 1011;
}

export function registerInstallManagement(app: FastifyInstance, target: NodeInstallTarget, claims: NodeInstallClaims | CloudNodeInstallProxy,
  refresh: Options["refresh"], joined?: Options["joined"]) {
  const base = NODE_INSTALL_INTENT_PATHS[target];
  app.post(base, { bodyLimit: 4096 }, async (request, reply) => {
    const { origin } = NodeInstallCreateSchema.parse(request.body);
    const data = await claims.create(await refresh(request), origin);
    return reply.header("cache-control", "no-store").code(201).send({ data });
  });
  app.get(`${base}/:id`, async (request, reply) => {
    const data = await claims.restore(IdParamsSchema.parse(request.params).id, await refresh(request));
    return reply.header("cache-control", "no-store").send({ data });
  });
  app.post(`${base}/:id/decision`, { bodyLimit: 2048 }, async (request, reply) => {
    const { id } = IdParamsSchema.parse(request.params);
    const actor = await refresh(request);
    const before = joined ? await claims.restore(id, actor) : undefined;
    const data = await claims.decide(id, request.body, actor);
    if (data.nodeId && before?.status !== "approved") joined?.(data.nodeId);
    return reply.header("cache-control", "no-store").send({ data });
  });
  app.get(`${base}/:id/events`, { websocket: true }, (socket, request) => {
    const { id } = IdParamsSchema.parse(request.params);
    let lastRevision = 0;
    const notify = async () => {
      try {
        const current = await claims.restore(id, await refresh(request));
        if (socket.readyState !== 1 || current.revision <= lastRevision) return;
        lastRevision = current.revision;
        socket.send(JSON.stringify({ installId: id, revision: current.revision }));
        if (current.status !== "pending" && current.status !== "waiting") socket.close();
      } catch (error) {
        socket.close(subscriptionCloseCode(error));
      }
    };
    try {
      const unsubscribe = claims.subscribe(id, controlPlaneRequestActor(request), () => { void notify(); });
      socket.once("close", unsubscribe);
      socket.on("message", () => socket.close(1008));
      void notify();
    } catch (error) {
      socket.close(subscriptionCloseCode(error));
    }
  });
}

export function registerNodeInstallRoutes(app: FastifyInstance, { claims, refresh, joined }: Options) {
  registerInstallManagement(app, "direct", claims, refresh, joined);

  const sources = new Map<string, number>();
  let active = 0;
  app.get(NODE_INSTALL_CLAIM_PATH, { websocket: true, config: PUBLIC_CONTROL_PLANE_ROUTE }, (socket, request) => {
    const source = request.socket.remoteAddress ?? request.ip;
    if (request.headers.origin || active >= 256 || (sources.get(source) ?? 0) >= 16) return socket.close(1008);
    active++;
    sources.set(source, (sources.get(source) ?? 0) + 1);
    let session: ReturnType<NodeInstallClaims["challenge"]>;
    let submitted = false;
    let alive = true;
    const online = () => socket.readyState === 1;
    const finish = (status: "approved" | "closed") => {
      if (!online()) return;
      socket.send(JSON.stringify({ status }));
      socket.close();
    };
    let deadline = setTimeout(() => socket.terminate(), 30_000).unref();
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 15_000).unref();
    socket.on("pong", () => { alive = true; });
    socket.once("close", () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      active--;
      const remaining = (sources.get(source) ?? 1) - 1;
      if (remaining) sources.set(source, remaining);
      else sources.delete(source);
      session?.disconnect();
    });
    socket.on("message", (payload, binary) => {
      if (submitted || binary || !Buffer.isBuffer(payload) || payload.length > 2048) return socket.close(1008);
      try {
        const input: unknown = JSON.parse(payload.toString());
        if (!session) {
          session = claims.challenge(source, input, { online, approved: () => finish("approved") });
          if (!session) return socket.close(1008);
          socket.send(JSON.stringify(session.challenge));
          return;
        }
        submitted = true;
        clearTimeout(deadline);
        deadline = setTimeout(() => finish("closed"), 600_000).unref();
        void session.prove(input).catch(() => socket.close(1011));
      } catch {
        socket.close(1008);
      }
    });
  });
}
