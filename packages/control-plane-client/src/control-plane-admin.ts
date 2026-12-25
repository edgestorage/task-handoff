import { NodeAgentKubernetesInstallationSchema } from "@task-handoff/protocol/control-plane";
import { z } from "zod";
import {
  ControlPlaneSecurityWarningSchema,
  ControlPlaneSettingsSchema,
  UpdateControlPlaneSettingsSchema,
} from "@task-handoff/protocol/control-plane";
import {
  CreateProxyInviteInputSchema,
  CreateProxyInviteResultSchema,
  PublicPendingProxyClaimSchema,
  PublicProxyBindingSchema,
  PublicProxyInviteSchema,
} from "@task-handoff/protocol/control-plane-proxy";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { jsonRequest } from "./json-request.ts";
import { binaryUnsupported } from "./errors.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).passthrough();

const ControlPlaneStatusSchema = z.object({
  protocolVersion: z.string(),
  build: z.record(z.string(), z.unknown()).optional(),
  storage: z.record(z.string(), z.string()),
  securityWarnings: z.array(ControlPlaneSecurityWarningSchema).optional(),
}).passthrough();

const CloudIdentitySchema = z.object({
  controlPlaneId: z.string(),
  algorithm: z.literal("Ed25519"),
  publicKey: z.string(),
  fingerprint: z.string(),
}).strip();

const CloudConnectivitySchema = z.object({
  version: z.literal(2),
  serviceOrigin: z.string(),
  activeOrigin: z.string().url().optional(),
  // Runtime diagnostic, absent in v0.0.46 responses. Binding status is unchanged.
  originConflict: z.object({ configuredServiceOrigin: z.string().url() }).strip().optional(),
  status: z.enum(["unbound", "pending-claim", "active", "pending-revocation", "clone-conflict"]),
  // Node relay follows the active binding; `nodeRelay` is ignored for N-1 wire
  // compatibility and is not part of the current client model.
  scopes: z.object({ deviceAccess: z.boolean() }).strip(),
  remoteAccessEnabled: z.boolean(),
  accountId: z.string().optional(),
  bindingId: z.string().optional(),
  bindingRevision: z.number().int().optional(),
  updatedAt: z.string(),
  identity: CloudIdentitySchema,
  cloudControlPlaneId: z.string().optional(),
  hasBackgroundCredential: z.boolean(),
  remoteResult: z.enum(["confirmed", "unknown"]).optional(),
  catalogRevision: z.number().int().positive().optional(),
  catalogPublication: z.object({
    status: z.enum(["pending", "published", "failed"]),
    revision: z.number().int().positive().optional(),
    publishedAt: z.string().datetime().optional(),
    errorCode: z.string().trim().min(1).max(120).optional(),
  }).strip().optional(),
}).strip();

export const CloudAccessRoleSchema = z.object({
  roleId: z.string().regex(/^role_[a-z0-9][a-z0-9_-]*$/).max(80),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500).optional(),
  system: z.boolean(),
  status: z.enum(["active", "archived"]),
}).strip();

export const CloudAccessSettingsSchema = z.object({
  bindingId: z.string(),
  ownerRoleId: z.string().regex(/^role_[a-z0-9][a-z0-9_-]*$/).max(80),
  availableRoleIds: z.array(z.string().regex(/^role_[a-z0-9][a-z0-9_-]*$/).max(80)).min(1).max(256),
  settingsRevision: z.number().int().positive(),
  updatedAt: z.string().datetime(),
  catalogRevision: z.number().int().nonnegative(),
  roles: z.array(CloudAccessRoleSchema).max(256),
}).strip();

export type CloudAccessSettings = z.infer<typeof CloudAccessSettingsSchema>;
export type CloudAccessRole = z.infer<typeof CloudAccessRoleSchema>;

/** Account node directory projection: only allowlisted identity fields, never endpoints or business data. */
const CloudResourceAccessSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner") }).strip(),
  z.object({ kind: z.literal("shared"), shareId: z.string(), revision: z.number().int().positive(), role: z.literal("use"), expiresAt: z.string().datetime() }).strip(),
]);

const CloudAccountNodeSchema = z.object({
  nodeHandle: z.string(),
  displayName: z.string().optional(),
  publicKeyFingerprint: z.string(),
  status: z.enum(["active", "suspended", "revoked"]),
  revision: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  access: CloudResourceAccessSchema.optional(),
}).strip();

const CloudNodeRelayStateSchema = z.object({
  channels: z.array(z.object({ nodeHandle: z.string(), nodeId: z.string(), allocationId: z.string(), connectedAt: z.string(), connected: z.boolean() }).strip()),
  claims: z.array(z.object({ nodeHandle: z.string(), requestedAt: z.string() }).strip()),
  errors: z.array(z.object({ nodeHandle: z.string(), code: z.string(), message: z.string(), at: z.string() }).strip()),
  onboarding: z.array(z.object({ nodeHandle: z.string(), tokenId: z.string().optional(), at: z.string() }).strip()),
  trust: z.array(z.object({
    nodeHandle: z.string(),
    nodeId: z.string(),
    displayName: z.string().optional(),
    state: z.enum(["pending", "rejected", "expired"]),
    reason: z.string(),
    controlPlaneId: z.string(),
    controlPlaneFingerprint: z.string(),
    comparisonCode: z.string(),
    requestId: z.string().optional(),
    requestedAt: z.string(),
    expiresAt: z.string().optional(),
    observedAt: z.string(),
  }).strip()).default([]),
}).strip();

const CloudAccountNodesSchema = z.object({
  signedIn: z.boolean(),
  nodeRelay: CloudNodeRelayStateSchema,
  items: z.array(CloudAccountNodeSchema),
}).strip();

const CloudNodeClaimSchema = z.object({
  claimed: z.boolean(),
  nodeHandle: z.string(),
  controlPlaneId: z.string(),
  status: z.string(),
  revision: z.number().int().nonnegative(),
  trustRetryQueued: z.boolean().optional(),
  trustRetryUnsupportedReason: z.string().optional(),
}).passthrough();

const CloudNodeClaimRevocationSchema = z.object({
  nodeHandle: z.string(),
  status: z.string(),
  revision: z.number().int().nonnegative().optional(),
}).passthrough();

/**
 * Both node-side commands rendered from one token, shown exactly once: the CLI
 * bind for a machine that already runs an agent, and the installer command for
 * a machine with nothing deployed.
 */
const CloudNodeBindingInfoSchema = z.object({
  targetMaskedEmail: z.string().max(320).regex(/^[^@\s*]?\*{3}@[^@\s]+$/u).optional(),
  bound: z.boolean(), nodeHandle: z.string().min(1).optional(), sameAccount: z.boolean(),
  rebindRequired: z.boolean(), canReplace: z.boolean(),
  maskedEmail: z.string().max(320).regex(/^[^@\s*]?\*{3}@[^@\s]+$/u).optional(),
});

const CloudRelayNodeBindingSchema = z.object({
  bound: z.boolean(),
  nodeHandle: z.string().trim().min(1).max(160).optional(),
  tokenId: z.string().trim().min(1).max(160).optional(),
  expiresAt: z.string().datetime().optional(),
}).passthrough();

const CloudNodeBindingTokenSchema = z.object({
  tokenId: z.string(),
  expiresAt: z.string(),
  command: z.string(),
  installCommand: z.string(),
  // Compatibility for v0.0.56: absent on older Control Planes; disable only Helm binding.
  bindingToken: z.string().optional(),
}).strip();

const CloudNodeBindingTokenCancelSchema = z.object({ tokenId: z.string(), cancelled: z.literal(true) }).strip();

const CloudAccountRequestSchema = z.object({
  requestId: z.string(),
  scope: z.string(),
  expiresAt: z.string(),
  authorizationUrl: z.string(),
}).strip();

const CloudAccountSessionSchema = z.object({
  signedIn: z.boolean(),
  accountId: z.string().optional(),
  email: z.string().optional(),
  sessionExpiresAt: z.string().optional(),
  reauthRequired: z.boolean().optional(),
  pendingRequest: z.object({ requestId: z.string(), authorizationUrl: z.string().optional(), scope: z.string().optional(), expiresAt: z.string().optional() }).strip().optional(),
  requestFailure: z.object({ requestId: z.string(), scope: z.string().optional(), code: z.string() }).strip().optional(),
}).strip();

const CloudBindingChallengeSchema = z.object({
  challengeCode: z.string(),
  authorizationUrl: z.string(),
  payload: z.object({
    controlPlaneId: z.string(),
    publicKeyFingerprint: z.string(),
    expiresAt: z.string(),
    hostname: z.string().optional(),
  }).strip(),
  signature: z.string(),
}).strip();

const ProxyDiagnosticSchema = z.object({
  bindingId: z.string(),
  activeHttp: z.number().int().nonnegative(),
  activeStreams: z.number().int().nonnegative(),
  activeWebSockets: z.number().int().nonnegative(),
});

const ClaimMutationResultSchema = z.record(z.string(), z.unknown());

export function createControlPlaneAdminApi(transport: ControlPlaneClientTransport) {
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => (
    (await transport.request(path, DataSchema(schema), init)).data
  );
  const invitePath = (inviteId: string) => `/api/control-plane-proxy/invites/${encodeURIComponent(inviteId)}`;
  const bindingPath = (bindingId: string) => `/api/control-plane-proxy/bindings/${encodeURIComponent(bindingId)}`;
  const pendingClaimPath = (claimId: string) => `/api/control-plane-proxy/pending-claims/${encodeURIComponent(claimId)}`;
  return {
    status(signal?: AbortSignal) {
      return requestData("/api/control-plane/status", ControlPlaneStatusSchema, { signal });
    },
    getSettings(signal?: AbortSignal) {
      return requestData("/api/control-plane/settings", ControlPlaneSettingsSchema, { signal });
    },
    updateSettings(input: unknown) {
      const parsed = UpdateControlPlaneSettingsSchema.parse(input);
      return requestData("/api/control-plane/settings", ControlPlaneSettingsSchema, jsonRequest("PATCH", parsed));
    },
    async exportDiagnosticLogs() {
      if (!transport.requestBinary) throw binaryUnsupported();
      return transport.requestBinary("/api/control-plane/diagnostic-logs/export");
    },
    nodeAgentKubernetesInstallation(signal?: AbortSignal) {
      return requestData("/api/node-agent-kubernetes-installation", NodeAgentKubernetesInstallationSchema.nullable(), { signal });
    },
    cloudConnectivity(signal?: AbortSignal) {
      return requestData("/api/cloud-connectivity", CloudConnectivitySchema, { signal });
    },
    cloudAccessSettings(signal?: AbortSignal) {
      return requestData("/api/cloud-connectivity/access-settings", CloudAccessSettingsSchema, { signal });
    },
    updateCloudAccessSettings(input: { expectedSettingsRevision: number; availableRoleIds: string[] }) {
      return requestData("/api/cloud-connectivity/access-settings", CloudAccessSettingsSchema, jsonRequest("PATCH", input));
    },
    createCloudChallenge() {
      return requestData("/api/cloud-connectivity/challenges", CloudBindingChallengeSchema, jsonRequest("POST", {}));
    },
    cloudAccount(signal?: AbortSignal) {
      return requestData("/api/cloud-account", CloudAccountSessionSchema, { signal });
    },
    createCloudSignInRequest() {
      return requestData("/api/cloud-account/sign-in-requests", CloudAccountRequestSchema, jsonRequest("POST", {}));
    },
    createCloudSignInAndBindRequest() {
      return requestData("/api/cloud-account/sign-in-and-bind-requests", CloudAccountRequestSchema, jsonRequest("POST", {}));
    },
    signOutCloudAccount() {
      return requestData("/api/cloud-account/sign-out", CloudAccountSessionSchema, jsonRequest("POST", {}));
    },
    createCloudBindingRequest() {
      return requestData("/api/cloud-connectivity/binding-requests", CloudAccountRequestSchema, jsonRequest("POST", {}));
    },
    setCloudRemoteAccess(enabled: boolean) {
      // Send the legacy field as enabled so an N-1 Control Plane cannot tear
      // down node relay when the operator changes device access.
      return requestData("/api/cloud-connectivity/remote-access", CloudConnectivitySchema, jsonRequest("POST", { scopes: { deviceAccess: enabled, nodeRelay: true } }));
    },
    setCloudScopes(scopes: { deviceAccess: boolean }) {
      return requestData("/api/cloud-connectivity/remote-access", CloudConnectivitySchema, jsonRequest("POST", { scopes: { deviceAccess: scopes.deviceAccess, nodeRelay: true } }));
    },
    disconnectCloud() {
      return requestData("/api/cloud-connectivity/disconnect", CloudConnectivitySchema, jsonRequest("POST", {}));
    },
    resetConflictingCloudBinding() {
      return requestData("/api/cloud-connectivity/reset-binding", CloudConnectivitySchema, jsonRequest("POST", {}));
    },
    cloudAccountNodes(signal?: AbortSignal) {
      return requestData("/api/cloud-connectivity/account-nodes", CloudAccountNodesSchema, { signal });
    },
    claimCloudAccountNode(nodeHandle: string) {
      return requestData(`/api/cloud-connectivity/account-nodes/${encodeURIComponent(nodeHandle)}/claim`, CloudNodeClaimSchema, jsonRequest("POST", {}));
    },
    reapplyCloudAccountNodeClaim(nodeHandle: string) {
      return requestData(`/api/cloud-connectivity/account-nodes/${encodeURIComponent(nodeHandle)}/reapply`, CloudNodeClaimSchema, jsonRequest("POST", {}));
    },
    releaseCloudAccountNodeClaim(nodeHandle: string) {
      return requestData(`/api/cloud-connectivity/account-nodes/${encodeURIComponent(nodeHandle)}/claim`, CloudNodeClaimRevocationSchema, jsonRequest("DELETE"));
    },
    createCloudNodeBindingToken(input: { displayName?: string } = {}) {
      return requestData("/api/cloud-connectivity/node-binding-tokens", CloudNodeBindingTokenSchema, jsonRequest("POST", input));
    },
    cancelCloudNodeBindingToken(tokenId: string) {
      return requestData(`/api/cloud-connectivity/node-binding-tokens/${encodeURIComponent(tokenId)}`, CloudNodeBindingTokenCancelSchema, jsonRequest("DELETE"));
    },
    cloudNodeRelayState(signal?: AbortSignal) {
      return requestData("/api/cloud-connectivity/node-relay", CloudNodeRelayStateSchema, { signal });
    },
    cloudNodeBindingInfo(nodeId: string, signal?: AbortSignal) {
      return requestData(`/api/nodes/${encodeURIComponent(nodeId)}/cloud-relay-binding`, CloudNodeBindingInfoSchema, { signal });
    },
    bindCloudRelayNode(nodeId: string, replacement?: { expectedNodeHandle: string; targetAccountId: string }) {
      return requestData(`/api/nodes/${encodeURIComponent(nodeId)}/cloud-relay-binding`, CloudRelayNodeBindingSchema, jsonRequest("POST", replacement ? { replacement } : {}));
    },
    proxyInvites(signal?: AbortSignal) {
      return requestData("/api/control-plane-proxy/invites", z.array(PublicProxyInviteSchema), { signal });
    },
    createProxyInvite(input: unknown) {
      const parsed = CreateProxyInviteInputSchema.parse(input);
      return requestData("/api/control-plane-proxy/invites", CreateProxyInviteResultSchema, jsonRequest("POST", parsed));
    },
    revokeProxyInvite(inviteId: string) {
      return requestData(invitePath(inviteId), PublicProxyInviteSchema, jsonRequest("DELETE"));
    },
    proxyBindings(signal?: AbortSignal) {
      return requestData("/api/control-plane-proxy/bindings", z.array(PublicProxyBindingSchema), { signal });
    },
    revokeProxyBinding(bindingId: string) {
      return requestData(bindingPath(bindingId), PublicProxyBindingSchema, jsonRequest("DELETE"));
    },
    proxyDiagnostics(signal?: AbortSignal) {
      return requestData("/api/control-plane-proxy/diagnostics", z.array(ProxyDiagnosticSchema), { signal });
    },
    pendingProxyClaims(signal?: AbortSignal) {
      return requestData("/api/control-plane-proxy/pending-claims", z.array(PublicPendingProxyClaimSchema), { signal });
    },
    resumeProxyClaim(claimId: string) {
      return requestData(`${pendingClaimPath(claimId)}/resume`, ClaimMutationResultSchema, jsonRequest("POST", {}));
    },
    cancelProxyClaim(claimId: string, options: { force?: boolean } = {}) {
      const query = options.force ? "?force=true" : "";
      return requestData(`${pendingClaimPath(claimId)}${query}`, ClaimMutationResultSchema, jsonRequest("DELETE"));
    },
  };
}

export type ControlPlaneAdminApi = ReturnType<typeof createControlPlaneAdminApi>;
