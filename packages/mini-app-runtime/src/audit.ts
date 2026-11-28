import type { MiniAppCapability } from "@task-handoff/mini-app-protocol";

export type MiniAppAuditEvent = {
  type: "mini-app.host-call";
  appId: string;
  revision: number;
  requestId: string;
  method: string;
  capability: MiniAppCapability | "app";
  operation: string;
  outcome: "allowed" | "denied" | "failed";
  at: string;
};

export interface MiniAppAuditSink {
  record(event: MiniAppAuditEvent): void;
}

export const NOOP_MINI_APP_AUDIT_SINK: MiniAppAuditSink = Object.freeze({ record() {} });
