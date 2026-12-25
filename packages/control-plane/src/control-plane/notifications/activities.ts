import { ActivityGrantSchema, activityRevocationInput, activitySubmissionInput, type ActivityGrant, type ActivityState } from "@task-handoff/cloud-contracts";
import { CompactEncrypt } from "jose";
import { ActivityPreviewKeySchema, ActivityScopeSchema, type ActivityScope } from "@task-handoff/protocol/node-notifications";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import { ActivityMessages, activitySessionKey, type ActivitySource } from "./activity-messages.ts";
import type { ControlPlaneService } from "../application/service.ts";
import type { ActivityDevice } from "../auth/database/notification-push.ts";
import type { PushOptions } from "./devices.ts";

type Inbox = Pick<ControlPlaneService, "cachedControlledInstanceAccess" | "listAiSessions"> & Partial<Pick<ControlPlaneService, "getAiSessionActiveMessage">>;
const messageInterval = 10_000;

export function projectActivity(target: ActivityScope, sources: ActivitySource[]): ActivityState {
  const state: ActivityState = { activeCount: 0, waitingCount: 0, approval: false };
  for (const source of sources) {
    if (target.kind === "session" && source.instanceId !== target.instanceId) continue;
    for (const session of source.sessions) {
      if (target.kind === "session" && session.id !== target.sessionId) continue;
      if (session.unread) state.unreadCount = (state.unreadCount ?? 0) + 1;
      if (session.status === "running") state.activeCount++;
      if (session.status === "waiting") {
        state.waitingCount++;
        state.approval ||= session.phase === "approval";
      }
    }
  }
  return state;
}

export class ActivityDelivery {
  private readonly options: PushOptions;
  private readonly inbox: Inbox;
  private readonly warn: () => void;
  private readonly abort = new AbortController();
  private readonly sent = new Map<number, { state: string; counts: string; at: number; participants: Set<string> }>();
  readonly messages = new ActivityMessages();
  private readonly events?: ControlPlaneEventBus;
  private trailing?: ReturnType<typeof setTimeout>;
  private trailingAt = Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private dirty = false;
  private backoff = 1000;

  constructor(options: PushOptions, inbox: Inbox, warn: () => void, events?: ControlPlaneEventBus) {
    this.options = options;
    this.inbox = inbox;
    this.warn = warn;
    this.events = events;
  }

  private defer(until: number) {
    if (until >= this.trailingAt || this.abort.signal.aborted) return;
    clearTimeout(this.trailing);
    this.trailingAt = until;
    this.trailing = setTimeout(() => {
      this.trailingAt = Infinity;
      this.schedule(0);
    }, Math.max(0, until - Date.now()));
    this.trailing.unref();
  }

  schedule(delay = 250) {
    if (this.abort.signal.aborted) return;
    if (this.running) { this.dirty = true; return; }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      let retry = false;
      this.running = this.refresh().then(() => { this.backoff = 1000; }).catch(() => {
        retry = true;
        this.warn();
      }).finally(() => {
        this.running = undefined;
        if (this.dirty || retry) this.schedule(this.dirty ? 250 : this.backoff);
        if (retry) this.backoff = Math.min(60_000, this.backoff * 2);
        this.dirty = false;
      });
    }, delay);
    this.timer.unref();
  }

  private async post(action: "revoke" | "state", body: ActivityGrant, input: string) {
    const { origin, signer, fetchImpl = fetch } = this.options;
    const response = await fetchImpl(`${origin}/api/v1/notifications/activity/${action}`, {
      method: "POST", redirect: "error", headers: { "content-type": "application/json" },
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(10_000)]),
      body: JSON.stringify({ ...body, signature: signer.sign(input) }),
    });
    await response.body?.cancel();
    if (response.status === 410) return false;
    if (!response.ok) throw new Error("Activity gateway unavailable");
    return true;
  }

  private async drop(row: ActivityDevice) {
    this.sent.delete(row.revision);
    await this.options.database.notificationPush.removeActivity(row.revision);
  }

  async remove(row: ActivityDevice) {
    const grant = this.read(row);
    if (grant) await this.post("revoke", grant, activityRevocationInput(grant));
    await this.drop(row);
    this.schedule();
  }

  private read(row: ActivityDevice) {
    try {
      const grant = ActivityGrantSchema.parse(JSON.parse(row.grantJson));
      if (grant.installationId === row.installationId && grant.grantRevision === row.revision && row.origin === this.options.origin
        && grant.senderPublicKey === this.options.signer.publicKey && Date.parse(grant.expiresAt) > Date.now()) return grant;
    } catch { return; }
  }

  async refresh() {
    const { database, allows } = this.options;
    const rows = await database.notificationPush.activities();
    if (!rows.length) { this.messages.subscribe(undefined, new Set(), new Set()); this.sent.clear(); return; }
    const snapshot = await this.inbox.listAiSessions();
    const instances = this.inbox.cachedControlledInstanceAccess();
    const revisions = new Set(rows.map((row) => row.revision));
    for (const revision of this.sent.keys()) if (!revisions.has(revision)) this.sent.delete(revision);
    const snapshots = new Map(snapshot.instances.map((entry) => [entry.instanceId, entry.aiSessions.sessions]));
    const demand = new Set<string>();
    const running = new Set<string>();
    const deliveries: Array<() => Promise<void>> = [];
    const checks = await Promise.allSettled(rows.map(async (row) => {
      const grant = this.read(row);
      if (!grant) return this.drop(row);
      let target: ActivityScope;
      let previewKey: ReturnType<typeof ActivityPreviewKeySchema.parse> | undefined;
      try {
        const stored = JSON.parse(row.targetJson);
        target = ActivityScopeSchema.parse(stored);
        previewKey = ActivityPreviewKeySchema.optional().parse(stored.previewKey);
      } catch { return this.remove(row); }
      if (!await allows(row)) return this.remove(row);
      const visible: ActivitySource[] = [];
      const previous = this.sent.get(row.revision);
      const participants = new Set<string>();
      let incomplete = false;
      for (const { nodeId, id: instanceId, online } of instances) {
        if (!online) continue;
        if (target.kind === "session" && instanceId !== target.instanceId) continue;
        if (!await allows(row, { nodeId, instanceId })) continue;
        const sessions = snapshots.get(instanceId);
        if (sessions) {
          const selected = target.kind === "summary" ? sessions : sessions.filter((session) => target.sessionId === session.id);
          visible.push({ instanceId, sessions: selected });
          for (const session of selected) {
            if (session.status === "running" || session.status === "waiting" || session.unread) participants.add(instanceId);
            if (previewKey && session.status === "running") {
              demand.add(instanceId);
              running.add(activitySessionKey(instanceId, session.id));
            }
          }
        } else if (!previous || previous.participants.has(instanceId)) {
          incomplete = true;
          participants.add(instanceId);
        }
      }
      const state = projectActivity(target, visible);
      const idle = !state.activeCount && !state.waitingCount && !state.unreadCount;
      if (idle && (incomplete || (!previous && !instances.length && snapshot.instances.length))) return;
      const counts = JSON.stringify(state);
      if (previewKey && previous?.counts === counts && state.activeCount && previous.at + messageInterval > Date.now()
        && [...previous.participants].every((id) => participants.has(id))) {
        this.defer(previous.at + messageInterval);
        return;
      }
      deliveries.push(async () => {
        const preview = previewKey && !idle ? await this.messages.preview(visible, this.inbox) : "";
        const serialized = JSON.stringify([counts, preview]);
        if (previous?.state === serialized) { previous.participants = participants; return; }
        if (preview && previewKey) {
          const ciphertext = await new CompactEncrypt(Buffer.from(preview)).setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM" }).encrypt(previewKey);
          if (ciphertext.length <= 2200) state.preview = ciphertext;
        }
        const input = { ...grant, state, revision: await database.notificationPush.nextRevision() };
        if (!await this.post("state", input, activitySubmissionInput(input))) return this.drop(row);
        if (idle && target.kind === "session") return this.drop(row);
        this.sent.set(row.revision, { state: serialized, counts, participants, at: Date.now() });
      });
    }));
    if (this.abort.signal.aborted) return;
    this.messages.subscribe(this.events, demand, running);
    const results = await Promise.allSettled(deliveries.map((deliver) => deliver()));
    if ([...checks, ...results].some((result) => result.status === "rejected")) throw new Error("Activity reconciliation failed");
  }

  async close() {
    clearTimeout(this.timer);
    clearTimeout(this.trailing);
    this.messages.subscribe(undefined, new Set(), new Set());
    this.abort.abort();
    await this.running;
  }
}
