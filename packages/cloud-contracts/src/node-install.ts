import { z } from "zod";
import { canonicalJson, DateTimeSchema, IdSchema, Sha256DigestSchema } from "./common.ts";
import { NodeRelayHandleSchema, relayHasCapability } from "./relay.ts";
import { PublicKeySchema } from "./node-relay.ts";

export const CLOUD_NODE_INSTALL_CAPABILITY = "node-install-claims-v1";
export const CLOUD_NODE_INSTALL_PATH = "/api/v1/node-relay/v1/install";

export function supportsCloudNodeInstall(capabilities: unknown): boolean {
  return relayHasCapability(capabilities, CLOUD_NODE_INSTALL_CAPABILITY);
}

const origin = z.string().max(2048).url().refine(value => {
  try { return value.startsWith("https://") && new URL(value).origin === value; }
  catch { return false; }
});
const revision = z.number().int().positive();
const nodeId = z.string().max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
const candidate = z.object({ nodeId, fingerprint: Sha256DigestSchema });
const management = z.object({ bindingId: IdSchema, bindingRevision: revision, actorId: z.string().min(1).max(160) });
export const CloudNodeInstallRequestSchema = z.discriminatedUnion("action", [
  management.extend({ action: z.literal("create"), origin }),
  management.extend({ action: z.literal("read"), installId: IdSchema }),
  management.extend({ action: z.literal("cancel"), installId: IdSchema, expectedRevision: revision }),
  management.extend({ action: z.enum(["approve", "reject"]), installId: IdSchema, expectedRevision: revision, ...candidate.shape }),
]);
export const CloudNodeInstallChangedSchema = z.object({ installId: IdSchema, revision });
export const CloudNodeInstallSnapshotSchema = CloudNodeInstallChangedSchema.extend({
  expiresAt: DateTimeSchema,
  status: z.enum(["waiting", "pending", "cancelled", "expired", "approved"]),
  candidates: z.array(candidate.extend({ online: z.boolean() })),
  nodeId: nodeId.optional(),
  nodeHandle: NodeRelayHandleSchema.optional(),
}).refine(value => (value.status === "pending") === (value.candidates.length > 0)
  && (value.status === "approved") === Boolean(value.nodeId)
  && (value.status === "approved") === Boolean(value.nodeHandle));

export const CloudNodeInstallHelloSchema = z.object({
  installId: IdSchema, nodeId, publicKey: PublicKeySchema, credentialHash: Sha256DigestSchema,
});
export const CloudNodeInstallChallengeSchema = z.object({
  sessionId: IdSchema, nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/), context: Sha256DigestSchema, expiresAt: DateTimeSchema,
});
export const CloudNodeInstallProofSchema = z.object({ signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) });
export const CloudNodeInstallResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("closed") }),
  z.object({
    status: z.literal("approved"), nodeHandle: NodeRelayHandleSchema, accountId: IdSchema, serviceOrigin: origin,
    credentialExpiresAt: DateTimeSchema, serviceSigningKey: z.object({ kid: z.string().trim().min(1).max(160), publicKey: PublicKeySchema }),
  }),
]);
export type CloudNodeInstallRequest = z.infer<typeof CloudNodeInstallRequestSchema>;
export type CloudNodeInstallSnapshot = z.infer<typeof CloudNodeInstallSnapshotSchema>;
export type CloudNodeInstallHello = z.infer<typeof CloudNodeInstallHelloSchema>;
export type CloudNodeInstallChallenge = z.infer<typeof CloudNodeInstallChallengeSchema>;
export type CloudNodeInstallResult = z.infer<typeof CloudNodeInstallResultSchema>;

export function cloudNodeInstallSigningInput(serviceOrigin: string, hello: CloudNodeInstallHello, challenge: CloudNodeInstallChallenge): string {
  return canonicalJson({ purpose: CLOUD_NODE_INSTALL_CAPABILITY, origin: origin.parse(serviceOrigin),
    hello: CloudNodeInstallHelloSchema.parse(hello), challenge: CloudNodeInstallChallengeSchema.parse(challenge) });
}
