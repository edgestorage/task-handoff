import type { ThMiniAppCapability } from "@task-handoff/th-mini-app-protocol";

export type ThMiniAppAuditEvent = {
  type: "th-mini-app.host-call";
  appId: string;
  revision: number;
  requestId: string;
  method: string;
  capability: ThMiniAppCapability | "app";
  operation: string;
  outcome: "allowed" | "denied" | "failed";
  at: string;
};

export interface ThMiniAppAuditSink {
  record(event: ThMiniAppAuditEvent): void;
}

export const NOOP_TH_MINI_APP_AUDIT_SINK: ThMiniAppAuditSink = Object.freeze({ record() {} });
