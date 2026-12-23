import type { AgentSubscriptionUsageWindow } from "@task-handoff/protocol/agent-subscription";

export type CodexMenuSubscription = {
  email?: string;
  windows?: readonly AgentSubscriptionUsageWindow[];
};

export { codexMenuLimits } from "@task-handoff/control-plane-client";
