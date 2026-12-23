import { z } from "zod";
import {
  AiSessionSubscriptionLoginInteractionSchema,
} from "./ai-session-provider-capabilities.ts";
import { DateTimeStringSchema, NonEmptyTrimmedTextSchema } from "./internal/text-schemas.ts";

export const AgentSubscriptionEventTopic = "agent.subscriptions";
export const AgentSubscriptionEventType = {
  Updated: "agent-subscription.updated",
} as const;

export const AGENT_SUBSCRIPTION_SNAPSHOT_STATES = [
  "not-authenticated",
  "authenticated",
  "unverified",
  "unavailable",
] as const;
export const AgentSubscriptionSnapshotStateSchema = z.enum(AGENT_SUBSCRIPTION_SNAPSHOT_STATES).catch("unavailable");
export type AgentSubscriptionSnapshotState = z.infer<typeof AgentSubscriptionSnapshotStateSchema>;

function normalizedOptionalText(max: number) {
  return z.preprocess((value) => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > max) return undefined;
    return trimmed;
  }, z.string().optional());
}

function normalizedOptionalBoolean() {
  return z.preprocess(
    (value) => typeof value === "boolean" ? value : undefined,
    z.boolean().optional(),
  );
}

function normalizedVisibleBoolean() {
  return z.preprocess(
    (value) => value === undefined ? true : typeof value === "boolean" ? value : false,
    z.boolean(),
  );
}

function tolerantBooleanFalse() {
  return z.preprocess((value) => value === true, z.boolean());
}

function normalizedOptionalRevision() {
  return z.preprocess(
    (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined,
    z.number().int().min(0).optional(),
  );
}

function normalizedOptionalDateTime() {
  return z.preprocess((value) => {
    if (typeof value !== "string") return undefined;
    const parsed = DateTimeStringSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  }, DateTimeStringSchema.optional());
}

function normalizedOptionalFiniteNumber() {
  return z.preprocess(
    (value) => typeof value === "number" && Number.isFinite(value) ? value : undefined,
    z.number().finite().optional(),
  );
}

function normalizedOptionalDurationMinutes() {
  return z.preprocess(
    (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined,
    z.number().int().min(0).optional(),
  );
}

function normalizedOptionalObject<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  return z.preprocess((value) => (
    value && typeof value === "object" && !Array.isArray(value) ? value : undefined
  ), schema.optional());
}

const HttpsUrlSchema = z.string().trim().min(1).max(4096).refine((value) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}, "Subscription login URLs must use HTTPS.");

export const AgentSubscriptionAccountDetailsSchema = z.object({
  email: normalizedOptionalText(320),
  planType: normalizedOptionalText(80),
}).strip();

/**
 * Authoritative subscription state for one instance and agent. Native RPC
 * identifiers, credentials, paths and process generations never cross this
 * public boundary. Account details are optional and may be omitted for
 * callers without management permission.
 */
export const AgentSubscriptionSnapshotSchema = z.object({
  streamId: NonEmptyTrimmedTextSchema.max(240),
  revision: z.number().int().min(0),
  state: AgentSubscriptionSnapshotStateSchema,
  loginPending: tolerantBooleanFalse(),
  reloadRequired: tolerantBooleanFalse(),
  account: normalizedOptionalObject(AgentSubscriptionAccountDetailsSchema),
  modelsRevision: normalizedOptionalRevision(),
  usageRevision: normalizedOptionalRevision(),
  updatedAt: DateTimeStringSchema,
}).strip();

export const AgentSubscriptionDeviceCodeExchangeSchema = z.object({
  kind: z.literal("device-code"),
  verificationUrl: HttpsUrlSchema,
  userCode: NonEmptyTrimmedTextSchema.max(240),
  expiresAt: DateTimeStringSchema.optional(),
}).strip();

export const AgentSubscriptionBrowserExchangeSchema = z.object({
  kind: z.literal("browser"),
  authorizationUrl: HttpsUrlSchema,
  expiresAt: DateTimeStringSchema.optional(),
}).strip();

export const AgentSubscriptionLoginExchangeSchema = z.discriminatedUnion("kind", [
  AgentSubscriptionDeviceCodeExchangeSchema,
  AgentSubscriptionBrowserExchangeSchema,
]);

export const AgentSubscriptionLoginStartInputSchema = z.object({
  interaction: AiSessionSubscriptionLoginInteractionSchema.optional(),
  confirmReauthorize: tolerantBooleanFalse(),
}).strip();

export const AgentSubscriptionLoginStartResultSchema = z.object({
  interaction: AgentSubscriptionLoginExchangeSchema,
}).strip();

export const AgentSubscriptionLoginCancelResultSchema = z.object({
  canceled: z.boolean(),
}).strip();

export const AgentSubscriptionReloadInputSchema = z.object({
  confirmReload: tolerantBooleanFalse(),
}).strip();

export const AgentSubscriptionReloadResultSchema = z.object({
  snapshot: AgentSubscriptionSnapshotSchema,
}).strip();

export const AgentSubscriptionCatalogModelSchema = z.object({
  modelName: NonEmptyTrimmedTextSchema.max(240),
  modelUpstreamName: NonEmptyTrimmedTextSchema.max(240),
  isDefault: normalizedOptionalBoolean(),
  visible: normalizedVisibleBoolean(),
}).strip();

export const AgentSubscriptionCatalogQuerySchema = z.object({
  cursor: normalizedOptionalText(4096),
  streamId: normalizedOptionalText(240),
  modelsRevision: z.preprocess((value) => {
    if (value === undefined || value === null || value === "") return undefined;
    const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    return Number.isInteger(number) && number >= 0 ? number : undefined;
  }, z.number().int().min(0).optional()),
}).strip();

function normalizedRequiredRevision() {
  return z.preprocess((value) => {
    if (value === undefined || value === null || value === "") return undefined;
    const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    return Number.isInteger(number) && number >= 0 ? number : undefined;
  }, z.number().int().min(0));
}

export const AgentSubscriptionCatalogDiffQuerySchema = z.object({
  streamId: normalizedOptionalText(240),
  fromRevision: normalizedRequiredRevision(),
}).strip();

export const AgentSubscriptionCatalogDiffSchema = z.object({
  streamId: NonEmptyTrimmedTextSchema.max(240),
  fromRevision: z.number().int().min(0),
  modelsRevision: z.number().int().min(0),
  upserted: z.array(AgentSubscriptionCatalogModelSchema).max(5000),
  removed: z.array(NonEmptyTrimmedTextSchema.max(240)).max(5000),
  updatedAt: DateTimeStringSchema,
}).strip();

export const AgentSubscriptionCatalogPageSchema = z.object({
  streamId: NonEmptyTrimmedTextSchema.max(240),
  modelsRevision: z.number().int().min(0),
  models: z.array(AgentSubscriptionCatalogModelSchema).max(5000),
  nextCursor: normalizedOptionalText(4096),
  updatedAt: DateTimeStringSchema,
}).strip();

export const AgentSubscriptionUsageWindowSchema = z.object({
  id: normalizedOptionalText(120),
  usedPercent: normalizedOptionalFiniteNumber(),
  windowDurationMinutes: normalizedOptionalDurationMinutes(),
  resetsAt: normalizedOptionalDateTime(),
}).strip();

export const AgentSubscriptionUsageSnapshotSchema = z.object({
  streamId: NonEmptyTrimmedTextSchema.max(240),
  usageRevision: z.number().int().min(0),
  windows: z.array(AgentSubscriptionUsageWindowSchema).max(16),
  updatedAt: DateTimeStringSchema,
}).strip();

export const AgentSubscriptionLogoutResultSchema = z.object({
  snapshot: AgentSubscriptionSnapshotSchema,
}).strip();

/** Lightweight event payload. Account details and login exchanges remain HTTP-only. */
export const AgentSubscriptionEventPayloadSchema = z.object({
  streamId: NonEmptyTrimmedTextSchema.max(240),
  revision: z.number().int().min(0),
  state: AgentSubscriptionSnapshotStateSchema,
  loginPending: tolerantBooleanFalse(),
  reloadRequired: tolerantBooleanFalse(),
  modelsRevision: normalizedOptionalRevision(),
  usageRevision: normalizedOptionalRevision(),
  updatedAt: DateTimeStringSchema,
}).strip();

export const AgentSubscriptionEventFrameSchema = z.object({
  type: z.literal(AgentSubscriptionEventType.Updated),
  topic: z.literal(AgentSubscriptionEventTopic),
  scope: z.object({
    instanceId: NonEmptyTrimmedTextSchema.max(120),
    agent: NonEmptyTrimmedTextSchema.max(120),
  }).passthrough(),
  payload: AgentSubscriptionEventPayloadSchema,
}).passthrough();

export type AgentSubscriptionSnapshot = z.infer<typeof AgentSubscriptionSnapshotSchema>;
export type AgentSubscriptionAccountDetails = z.infer<typeof AgentSubscriptionAccountDetailsSchema>;
export type AgentSubscriptionDeviceCodeExchange = z.infer<typeof AgentSubscriptionDeviceCodeExchangeSchema>;
export type AgentSubscriptionBrowserExchange = z.infer<typeof AgentSubscriptionBrowserExchangeSchema>;
export type AgentSubscriptionLoginExchange = z.infer<typeof AgentSubscriptionLoginExchangeSchema>;
export type AgentSubscriptionLoginStartInput = z.infer<typeof AgentSubscriptionLoginStartInputSchema>;
export type AgentSubscriptionLoginStartResult = z.infer<typeof AgentSubscriptionLoginStartResultSchema>;
export type AgentSubscriptionLoginCancelResult = z.infer<typeof AgentSubscriptionLoginCancelResultSchema>;
export type AgentSubscriptionReloadInput = z.infer<typeof AgentSubscriptionReloadInputSchema>;
export type AgentSubscriptionReloadResult = z.infer<typeof AgentSubscriptionReloadResultSchema>;
export type AgentSubscriptionCatalogModel = z.infer<typeof AgentSubscriptionCatalogModelSchema>;
export type AgentSubscriptionCatalogQuery = z.infer<typeof AgentSubscriptionCatalogQuerySchema>;
export type AgentSubscriptionCatalogDiffQuery = z.infer<typeof AgentSubscriptionCatalogDiffQuerySchema>;
export type AgentSubscriptionCatalogDiff = z.infer<typeof AgentSubscriptionCatalogDiffSchema>;
export type AgentSubscriptionCatalogPage = z.infer<typeof AgentSubscriptionCatalogPageSchema>;
export type AgentSubscriptionUsageWindow = z.infer<typeof AgentSubscriptionUsageWindowSchema>;
export type AgentSubscriptionUsageSnapshot = z.infer<typeof AgentSubscriptionUsageSnapshotSchema>;
export type AgentSubscriptionLogoutResult = z.infer<typeof AgentSubscriptionLogoutResultSchema>;
export type AgentSubscriptionEventPayload = z.infer<typeof AgentSubscriptionEventPayloadSchema>;
export type AgentSubscriptionEventFrame = z.infer<typeof AgentSubscriptionEventFrameSchema>;

export type AgentSubscriptionRevisionDisposition = "apply" | "stale" | "gap";

export function agentSubscriptionEventRevisionDisposition(
  current: { streamId: string; revision: number } | undefined,
  event: { streamId: string; revision: number },
): AgentSubscriptionRevisionDisposition {
  if (!current || current.streamId !== event.streamId) return "gap";
  if (event.revision <= current.revision) return "stale";
  return event.revision === current.revision + 1 ? "apply" : "gap";
}
