export type AgentSubscriptionState = "not-authenticated" | "authenticated" | "unverified" | "unavailable";

export type AgentSubscriptionAccountDetails = {
  email?: string;
  planType?: string;
};

export type AgentSubscriptionStatus = {
  state: AgentSubscriptionState;
  account?: AgentSubscriptionAccountDetails;
  loginPending?: boolean;
  reloadRequired?: boolean;
};

export type AgentSubscriptionLoginInteraction =
  | { kind: "device-code"; verificationUrl: string; userCode: string; expiresAt?: string }
  | { kind: "browser"; authorizationUrl: string; expiresAt?: string };

export type AgentSubscriptionModel = {
  modelName: string;
  modelUpstreamName: string;
  isDefault?: boolean;
  visible?: boolean;
};

export type AgentSubscriptionModelPage = {
  models: AgentSubscriptionModel[];
  nextCursor?: string;
};

export type AgentSubscriptionUsageWindow = {
  id?: string;
  usedPercent?: number;
  windowDurationMinutes?: number;
  resetsAt?: string;
};

export type AgentSubscriptionUsage = {
  windows: AgentSubscriptionUsageWindow[];
};

export type AgentSubscriptionNotification =
  | { type: "status"; status: AgentSubscriptionStatus }
  | { type: "models-invalidated" }
  | { type: "usage"; usage: AgentSubscriptionUsage };

export type AgentSubscriptionAdapter = {
  readStatus(): Promise<AgentSubscriptionStatus>;
  subscribe(listener: (notification: AgentSubscriptionNotification) => void): () => void;
  dispose(): void | Promise<void>;
  startLogin?: (options?: { interaction?: "device-code" | "browser" }) => Promise<AgentSubscriptionLoginInteraction>;
  cancelLogin?: () => Promise<void>;
  logout?: () => Promise<void>;
  listModels?: (input?: { cursor?: string }) => Promise<AgentSubscriptionModelPage>;
  readUsage?: () => Promise<AgentSubscriptionUsage>;
  reload?: () => Promise<AgentSubscriptionStatus>;
  identityContinuityConfirmationRequired?: () => boolean;
  confirmIdentityContinuity?: () => void | Promise<void>;
};
