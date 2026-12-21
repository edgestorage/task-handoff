import { randomBytes } from "node:crypto";
import { z } from "zod";
import { NodeInstallDecisionSchema, NodeInstallSnapshotSchema, NodeSchema, type NodeInstallSnapshot } from "@task-handoff/protocol/control-plane";
import { NodeInstallHelloSchema, NodeInstallOriginSchema, NodeInstallProofSchema, type NodeInstallProof } from "@task-handoff/protocol/node-install-claim";
import { nodeInstallFingerprint, verifyNodeInstallProof } from "@task-handoff/runtime-shared/security/node-install-claim";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import { assertCan, type ControlPlaneActor } from "../auth/authorization.ts";
import type { UserAuditRecord } from "../auth/user-records.ts";
import type { ControlPlaneDatabase } from "../persistence/database/index.ts";
import type { ControlPlaneNodeStore } from "./repository.ts";

const intentLifetime = 600_000;
const recoveryWindow = 600_000;
const challengeLifetime = 30_000;
const approvalDetails = z.object({
  revision: z.number().int().positive(), origin: NodeInstallOriginSchema, expiresAt: z.number().int().positive(),
  recoverUntil: z.number().int().positive(), nodeId: NodeInstallHelloSchema.shape.nodeId,
  fingerprint: z.string().regex(/^sha256:[A-Za-z0-9_-]{43}$/), keyId: NodeInstallProofSchema.shape.keyId,
  accountId: z.string().optional(), bindingId: z.string().optional(), bindingRevision: z.number().int().optional(),
});
type Manager = Extract<ControlPlaneActor, { type: "user" | "cloud-account" }>;
type Peer = { online(): boolean; approved(): void };
type Candidate = {
  nodeId: string;
  fingerprint: string;
  session?: { peer: Peer; pairing: Omit<NodeInstallProof, "signature"> };
};
type Intent = {
  installId: string;
  owner: string;
  origin: string;
  expiresAt: number;
  revision: number;
  candidates: Map<string, Candidate>;
  rejected: Set<string>;
  terminal?: "cancelled" | "expired" | "approved";
  winner?: { nodeId: string; fingerprint: string };
  deciding: boolean;
  disconnected?: boolean;
};
type Options = {
  database: ControlPlaneDatabase;
  nodes: ControlPlaneNodeStore;
  origin(): string | undefined;
  now?: () => number;
  changed?(change: { installId: string; revision: number }): void;
};

function failure(statusCode: number, code: string) {
  return Object.assign(new Error("Node installation request cannot be completed."), { statusCode, code });
}

export function nodeInstallManager(actor?: ControlPlaneActor): Manager {
  if (!actor || (actor.type !== "user" && actor.type !== "cloud-account")) throw failure(401, "CONTROL_PLANE_AUTH_REQUIRED");
  assertCan(actor, "manage-node-auth", { type: "node" });
  if (actor.nodeScope.kind !== "all" || (actor.type === "user" && actor.requiresPasswordChange)) throw failure(403, "CONTROL_PLANE_FORBIDDEN");
  return actor;
}

function owner(actor: Manager) {
  return JSON.stringify(actor.type === "user" ? [actor.type, actor.userId] : [actor.type, actor.accountId, actor.bindingId, actor.bindingRevision]);
}

function identity(candidate: Pick<Candidate, "nodeId" | "fingerprint">) {
  return JSON.stringify([candidate.nodeId, candidate.fingerprint]);
}

function snapshot(intent: Intent): NodeInstallSnapshot {
  return NodeInstallSnapshotSchema.parse({
    installId: intent.installId, revision: intent.revision, expiresAt: new Date(intent.expiresAt).toISOString(),
    status: intent.terminal ?? (intent.candidates.size ? "pending" : "waiting"),
    candidates: [...intent.candidates.values()].map(({ nodeId, fingerprint, session }) => ({ nodeId, fingerprint, online: Boolean(session) })),
    ...(intent.winner ? { nodeId: intent.winner.nodeId } : {}),
  });
}

export class NodeInstallClaims {
  private readonly options: Options;
  private readonly now: () => number;
  private readonly intents = new Map<string, Intent>();
  private readonly limits = new Map<string, { count: number; until: number }>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private closed = false;

  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.intents.clear();
    this.limits.clear();
    this.listeners.clear();
  }

  private rate(key: string, limit: number) {
    const now = this.now();
    let entry = this.limits.get(key);
    if (!entry || entry.until <= now) {
      if (this.limits.size >= 4096) {
        for (const [name, value] of this.limits) if (value.until <= now) this.limits.delete(name);
        if (this.limits.size >= 4096) return false;
      }
      entry = { count: 0, until: now + 60_000 };
      this.limits.set(key, entry);
    }
    return ++entry.count <= limit;
  }

  private schedule(delay: number, action: () => void) {
    const timer = setTimeout(() => { this.timers.delete(timer); action(); }, delay).unref();
    this.timers.add(timer);
  }

  private publish(intent: Intent) {
    intent.revision++;
    this.options.changed?.({ installId: intent.installId, revision: intent.revision });
    for (const notify of this.listeners.get(intent.installId) ?? []) notify();
  }

  private finish(intent: Intent, terminal: NonNullable<Intent["terminal"]>) {
    intent.terminal = terminal;
    intent.candidates.clear();
    intent.rejected.clear();
    this.publish(intent);
    this.schedule(recoveryWindow, () => this.intents.delete(intent.installId));
  }

  private expire(intent: Intent) {
    if (!intent.terminal && !intent.deciding && this.now() >= intent.expiresAt) this.finish(intent, "expired");
  }

  private audit(intent: Intent, actor: Manager, action: string, details: Record<string, unknown> = {}): UserAuditRecord {
    return {
      id: action === "approved" ? intent.installId : createId("audit"), action: `node-install.${action}`,
      ...(actor.type === "user" ? { actorUserId: actor.userId } : {}),
      targetType: "node-install", targetId: intent.installId, createdAt: new Date(this.now()).toISOString(),
      details: {
        ...(actor.type === "cloud-account" ? { accountId: actor.accountId, bindingId: actor.bindingId, bindingRevision: actor.bindingRevision } : {}),
        revision: intent.revision + 1, ...details,
      },
    };
  }

  async create(actor?: ControlPlaneActor, expectedOrigin?: string) {
    const principal = nodeInstallManager(actor);
    const origin = NodeInstallOriginSchema.safeParse(this.options.origin());
    if (this.closed || !origin.success) throw failure(503, "NODE_INSTALL_UNAVAILABLE");
    if (expectedOrigin !== undefined && NodeInstallOriginSchema.safeParse(expectedOrigin).data !== origin.data) throw failure(409, "NODE_INSTALL_ORIGIN_CHANGED");
    const subject = owner(principal);
    if (this.intents.size >= 512 || !this.rate(`create:${subject}`, 8)) throw failure(429, "NODE_INSTALL_RATE_LIMIT");
    const intent: Intent = {
      installId: createId("install"), owner: subject, origin: origin.data, expiresAt: this.now() + intentLifetime,
      revision: 0, candidates: new Map(), rejected: new Set(), deciding: false,
    };
    this.intents.set(intent.installId, intent);
    try {
      await this.options.database.audit.put(this.audit(intent, principal, "created"));
    } catch (error) {
      this.intents.delete(intent.installId);
      throw error;
    }
    if (this.closed) throw failure(503, "NODE_INSTALL_UNAVAILABLE");
    this.schedule(Math.max(0, intent.expiresAt - this.now()), () => this.expire(intent));
    this.publish(intent);
    return snapshot(intent);
  }

  private owned(installId: string, principal: Manager) {
    const intent = this.intents.get(installId);
    if (!intent?.revision || intent.owner !== owner(principal)) throw failure(404, "NODE_INSTALL_NOT_FOUND");
    this.expire(intent);
    return intent;
  }

  read(installId: string, actor?: ControlPlaneActor) {
    return snapshot(this.owned(installId, nodeInstallManager(actor)));
  }

  private async approval(installId: string) {
    const audit = await this.options.database.audit.get(installId);
    if (audit?.action !== "node-install.approved" || audit.targetId !== installId || audit.targetType !== "node-install") return;
    const parsed = approvalDetails.safeParse(audit.details);
    if (!parsed.success || parsed.data.recoverUntil <= this.now() || this.closed) return;
    return { actorUserId: audit.actorUserId, ...parsed.data };
  }

  async restore(installId: string, actor?: ControlPlaneActor) {
    const principal = nodeInstallManager(actor);
    if (!this.intents.has(installId)) {
      const record = await this.approval(installId);
      const matches = record && (principal.type === "user" ? record.actorUserId === principal.userId
        : record.accountId === principal.accountId && record.bindingId === principal.bindingId && record.bindingRevision === principal.bindingRevision);
      if (!record || !matches) throw failure(404, "NODE_INSTALL_NOT_FOUND");
      if (!this.intents.has(installId)) {
        if (this.intents.size >= 512) throw failure(429, "NODE_INSTALL_RATE_LIMIT");
        this.intents.set(installId, {
          installId, owner: owner(principal), origin: record.origin, expiresAt: record.expiresAt, revision: record.revision,
          terminal: "approved", winner: { nodeId: record.nodeId, fingerprint: record.fingerprint },
          candidates: new Map(), rejected: new Set(), deciding: false,
        });
        this.schedule(record.recoverUntil - this.now(), () => this.intents.delete(installId));
      }
    }
    return this.read(installId, principal);
  }

  subscribe(installId: string, actor: ControlPlaneActor | undefined, notify: () => void) {
    this.owned(installId, nodeInstallManager(actor));
    const listeners = this.listeners.get(installId) ?? new Set();
    if (listeners.size >= 16) throw failure(429, "NODE_INSTALL_RATE_LIMIT");
    listeners.add(notify);
    this.listeners.set(installId, listeners);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) this.listeners.delete(installId);
    };
  }

  challenge(source: string, input: unknown, peer: Peer) {
    const origin = NodeInstallOriginSchema.safeParse(this.options.origin());
    const hello = NodeInstallHelloSchema.safeParse(input);
    if (this.closed || !origin.success || !hello.success || !this.rate("global", 1024)
      || !this.rate(`source:${source}`, 32) || !this.rate(`intent:${hello.data.installId}`, 64)) return;
    let pendingChallenge: { sessionId: string; nonce: string; expiresAt: string } | undefined = {
      sessionId: createId("session"), nonce: randomBytes(32).toString("base64url"),
      expiresAt: new Date(this.now() + challengeLifetime).toISOString(),
    };
    let detached = false;
    let attached: Candidate | undefined;
    const { installId, nodeId, publicKey } = hello.data;
    return {
      get challenge() {
        if (!pendingChallenge) throw failure(409, "NODE_INSTALL_CHALLENGE_CONSUMED");
        return pendingChallenge;
      },
      prove: async (raw: unknown) => {
        const challenge = pendingChallenge;
        pendingChallenge = undefined;
        if (!challenge || detached || this.closed) return;
        const parsed = NodeInstallProofSchema.safeParse(raw);
        if (!parsed.success || !peer.online() || Date.parse(challenge.expiresAt) <= this.now()
          || !verifyNodeInstallProof({ origin: origin.data, hello: hello.data, challenge }, parsed.data)) return;
        const { secret, keyId, pairedAt } = parsed.data;
        const fingerprint = nodeInstallFingerprint(publicKey);
        const intent = this.intents.get(installId);
        if (!intent || intent.terminal === "approved") {
          const record = await this.approval(installId);
          if (!record || record.origin !== origin.data || record.nodeId !== nodeId || record.fingerprint !== fingerprint || record.keyId !== keyId) return;
          const node = this.options.nodes.get(nodeId);
          if (node?.connectionEnabled && node.connectionMode === "reverse-wss" && node.auth.mode === "paired-hmac"
            && node.auth.pairing?.status === "paired" && node.auth.keyId === keyId && node.auth.secret === secret
            && node.auth.pairedAt === pairedAt && !detached && !this.closed && peer.online()) peer.approved();
          return;
        }
        this.expire(intent);
        if (!intent.revision || intent.origin !== origin.data || intent.terminal || intent.deciding) return;
        const key = identity({ nodeId, fingerprint });
        const previous = intent.candidates.get(key);
        if (intent.rejected.has(key) || (!previous && (intent.candidates.size >= 8 || intent.rejected.size >= 64))) return;
        attached = { nodeId, fingerprint, session: { peer, pairing: { keyId, secret, pairedAt } } };
        intent.candidates.set(key, attached);
        this.publish(intent);
      },
      disconnect: () => {
        pendingChallenge = undefined;
        detached = true;
        const intent = this.intents.get(installId);
        if (!attached || !intent || intent.candidates.get(identity(attached)) !== attached || !attached.session) return;
        delete attached.session;
        if (intent.deciding) intent.disconnected = true;
        else this.publish(intent);
      },
    };
  }

  async decide(installId: string, raw: unknown, actor?: ControlPlaneActor) {
    const principal = nodeInstallManager(actor);
    const intent = this.owned(installId, principal);
    const decision = NodeInstallDecisionSchema.parse(raw);
    const conflict = () => failure(409, "NODE_INSTALL_CONFLICT");
    if (intent.winner && decision.action === "approve" && identity(intent.winner) === identity(decision)) return snapshot(intent);
    if (intent.terminal || intent.deciding || decision.expectedRevision !== intent.revision) throw conflict();
    intent.deciding = true;
    try {
      if (decision.action === "cancel") {
        await this.options.database.audit.put(this.audit(intent, principal, "cancelled"));
        this.finish(intent, "cancelled");
      } else {
        const key = identity(decision);
        const candidate = intent.candidates.get(key);
        if (!candidate) throw conflict();
        const selected = { nodeId: candidate.nodeId, fingerprint: candidate.fingerprint };
        if (decision.action === "reject") {
          await this.options.database.audit.put(this.audit(intent, principal, "rejected", selected));
          delete candidate.session;
          intent.candidates.delete(key);
          intent.rejected.add(key);
          this.publish(intent);
        } else {
          const session = candidate.session;
          if (!session) throw conflict();
          const validate = () => {
            if (this.closed || this.now() >= intent.expiresAt || !session.peer.online() || candidate.session !== session
              || NodeInstallOriginSchema.safeParse(this.options.origin()).data !== intent.origin) throw conflict();
          };
          validate();
          const timestamp = new Date(this.now()).toISOString();
          const node = NodeSchema.parse({
            id: candidate.nodeId, name: candidate.nodeId, connectionMode: "reverse-wss",
            auth: { mode: "paired-hmac", ...session.pairing, pairing: { status: "paired" } },
            status: "unknown", health: "unknown", capabilities: {}, labels: {}, createdAt: timestamp, updatedAt: timestamp,
          });
          await this.options.nodes.insert(node, this.audit(intent, principal, "approved", {
            ...selected, origin: intent.origin, expiresAt: intent.expiresAt, keyId: session.pairing.keyId, recoverUntil: this.now() + recoveryWindow,
          }), validate);
          intent.winner = selected;
          this.finish(intent, "approved");
          if (session.peer.online()) session.peer.approved();
        }
      }
      return snapshot(intent);
    } finally {
      intent.deciding = false;
      this.expire(intent);
      if (intent.disconnected && !intent.terminal && intent.revision === decision.expectedRevision) this.publish(intent);
      delete intent.disconnected;
    }
  }
}
