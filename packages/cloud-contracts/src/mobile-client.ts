import { z } from "zod";
import { RELAY_DEFAULT_MAX_CANDIDATES, RELAY_SESSION_POLICY_CAPABILITY } from "./versions.ts";
import {
  AccountPublicProfileSchema,
  AppleNativeChallengeRequestSchema, AppleNativeChallengeResponseSchema, AppleNativeCompleteRequestSchema, AppleNativeAuthorizationResponseSchema, ProviderAccountConfirmationRequestSchema,
  type AppleNativeChallengeRequest, type AppleNativeChallengeResponse, type AppleNativeCompleteRequest, type AppleNativeAuthorizationResponse, type ProviderAccountConfirmationRequest,
  DeviceSessionSchema,
  MobileAuthorizationResponseSchema,
  MobileRefreshRecoveryRequestSchema,
  MobileTokenResponseSchema,
  TotpEnrollmentResponseSchema,
  type AccountPublicProfile,
  type DeviceSession,
  type MobileAuthorizationResponse,
  type MobileTokenResponse,
  type TotpEnrollmentResponse,
} from "./account.ts";
import { AccessTicketSchema, ConfirmedRelayAllocationSchema, RelayAllocationSchema, RelaySelectionSchema, RESOURCE_SHARING_CAPABILITY_HEADER, RESOURCE_SHARING_CLIENT_CAPABILITY, type AccessTicket, type ConfirmedRelayAllocation, type RelayAllocation, type RelaySelection } from "./relay.ts";
import {
  IDEMPOTENCY_KEY_HEADER,
  RelaySessionBootstrapResultSchema,
  RelaySessionConfirmationResultSchema,
  RelaySessionRenewalResponseSchema,
  type RelaySessionBootstrapResult,
  type RelaySessionConfirmationResult,
  type RelaySessionRenewalResponse,
} from "./relay-session.ts";
import { OfficialAccountClient, officialClientError } from "./client.ts";

export type OfficialApiInput = Readonly<Record<string, unknown>>;
export type OfficialProviderId = "email" | "google" | "github" | "apple" | (string & {});
export const MOBILE_PUBLIC_PROVIDERS_PATH = "/api/v1/auth/providers";
export const MOBILE_REFRESH_RECOVERY_PATH = "/api/v1/auth/refresh-recovery";

export const OfficialProviderSummarySchema = z.object({ id: z.string(), displayName: z.string(), icon: z.string().optional() });
export type OfficialProviderSummary = z.infer<typeof OfficialProviderSummarySchema>;

export class OfficialMobileAccountClient extends OfficialAccountClient {
  protected override requestHeaders(): Record<string, string> {
    return {
      ...super.requestHeaders(),
      "x-task-handoff-client": "mobile",
      [RESOURCE_SHARING_CAPABILITY_HEADER]: `${RESOURCE_SHARING_CLIENT_CAPABILITY},${RELAY_SESSION_POLICY_CAPABILITY}`,
    };
  }

  register(input: OfficialApiInput): Promise<unknown> { return this.publicCall("/api/v1/auth/register", input, z.unknown()); }
  login(input: OfficialApiInput): Promise<MobileAuthorizationResponse> { return this.publicCall("/api/v1/auth/authorize", input, MobileAuthorizationResponseSchema); }
  beginAppleNative(input: AppleNativeChallengeRequest): Promise<AppleNativeChallengeResponse> {
    return this.publicCall("/api/v1/auth/providers/apple/native/challenge", AppleNativeChallengeRequestSchema.parse(input), AppleNativeChallengeResponseSchema);
  }
  completeAppleNative(input: AppleNativeCompleteRequest): Promise<AppleNativeAuthorizationResponse> {
    return this.publicCall("/api/v1/auth/providers/apple/native/complete", AppleNativeCompleteRequestSchema.parse(input), AppleNativeAuthorizationResponseSchema);
  }
  confirmProviderAccount(input: ProviderAccountConfirmationRequest): Promise<AppleNativeAuthorizationResponse> {
    return this.publicCall("/api/v1/auth/providers/confirm", ProviderAccountConfirmationRequestSchema.parse(input), AppleNativeAuthorizationResponseSchema);
  }
  exchangeAuthorizationCode(input: OfficialApiInput): Promise<MobileTokenResponse> { return this.publicCall("/api/v1/auth/token", input, MobileTokenResponseSchema); }
  refresh(input: OfficialApiInput): Promise<MobileTokenResponse> { return this.publicCall("/api/v1/auth/refresh", input, MobileTokenResponseSchema); }
  refreshWithRecovery(input: OfficialApiInput): Promise<MobileTokenResponse> {
    return this.publicCall(MOBILE_REFRESH_RECOVERY_PATH, MobileRefreshRecoveryRequestSchema.parse(input), MobileTokenResponseSchema);
  }
  verifyEmail(input: OfficialApiInput): Promise<unknown> { return this.publicCall("/api/v1/auth/verify-email", input, z.unknown()); }
  async publicProviders(): Promise<OfficialProviderSummary[]> {
    const response = await this.request(`${this.origin}${MOBILE_PUBLIC_PROVIDERS_PATH}`, { method: "GET", headers: this.requestHeaders(), credentials: "omit", redirect: "error" });
    const body: unknown = await response.json();
    if (!response.ok) throw officialClientError(body, response.status);
    return responseData(z.array(OfficialProviderSummarySchema), body);
  }
  stepUp(input: OfficialApiInput): Promise<unknown> { return this.dataCall("/api/v1/auth/step-up", "POST", z.unknown(), input); }
  logout() { return this.call("/api/v1/auth/logout", { method: "POST", body: "{}" }); }
  profile(): Promise<AccountPublicProfile> { return this.dataCall("/api/v1/account", "GET", AccountPublicProfileSchema.strip()); }
  devices(): Promise<DeviceSession[]> { return this.dataCall("/api/v1/devices", "GET", z.array(DeviceSessionSchema.strip())); }
  providers(): Promise<unknown[]> { return this.dataCall("/api/v1/providers", "GET", z.array(z.unknown())); }
  revokeDevice(deviceSessionId: string): Promise<unknown> { return this.dataCall(`/api/v1/devices/${encodeURIComponent(deviceSessionId)}`, "DELETE", z.unknown()); }
  beginTotp(input: OfficialApiInput): Promise<TotpEnrollmentResponse> { return this.dataCall("/api/v1/account/totp/enroll", "POST", TotpEnrollmentResponseSchema.strip(), input); }
  confirmTotp(input: OfficialApiInput): Promise<unknown> { return this.dataCall("/api/v1/account/totp/confirm", "POST", z.unknown(), input); }
  disableTotp(input: OfficialApiInput): Promise<unknown> { return this.dataCall("/api/v1/account/totp", "DELETE", z.unknown(), input); }
  changePassword(input: OfficialApiInput): Promise<unknown> { return this.dataCall("/api/v1/account/password", "PATCH", z.unknown(), input); }
  changeEmail(input: OfficialApiInput): Promise<unknown> { return this.dataCall("/api/v1/account/email", "PATCH", z.unknown(), input); }
  deleteAccount(input: OfficialApiInput = {}): Promise<unknown> { return this.dataCall("/api/v1/account", "DELETE", z.unknown(), input); }
  linkProvider(providerId: OfficialProviderId, input: OfficialApiInput): Promise<unknown> { return this.dataCall(`/api/v1/providers/${encodeURIComponent(providerId)}/link`, "POST", z.unknown(), input); }
  unlinkProvider(providerId: OfficialProviderId, input: OfficialApiInput): Promise<unknown> { return this.dataCall(`/api/v1/providers/${encodeURIComponent(providerId)}/unlink`, "POST", z.unknown(), input); }
  issueAccessTicket(input: OfficialApiInput): Promise<AccessTicket> { return this.dataCall("/api/v1/access-tickets", "POST", AccessTicketSchema.strip(), input); }
  allocateRelay(input: OfficialApiInput): Promise<RelayAllocation> { return this.dataCall("/api/v1/relay-allocations", "POST", RelayAllocationSchema, input); }
  /**
   * Requests a multi-candidate selection. Legacy `allocateRelay` stays available
   * for clients that never learned to probe, so the two shapes are separate
   * methods rather than one union the caller has to discriminate.
   */
  allocateRelaySelection(input: OfficialApiInput): Promise<RelaySelection> { return this.dataCall("/api/v1/relay-allocations", "POST", RelaySelectionSchema, { ...input, maxCandidates: input.maxCandidates ?? RELAY_DEFAULT_MAX_CANDIDATES }); }
  confirmRelaySelection(selectionId: string, input: OfficialApiInput): Promise<ConfirmedRelayAllocation> { return this.dataCall(`/api/v1/relay-selections/${encodeURIComponent(selectionId)}/confirm`, "POST", ConfirmedRelayAllocationSchema, input); }
  bootstrapRelaySession(input: OfficialApiInput, idempotencyKey: string): Promise<RelaySessionBootstrapResult> {
    return this.dataCall("/api/v1/relay-sessions/bootstrap", "POST", RelaySessionBootstrapResultSchema, input, idempotencyKey);
  }
  confirmRelaySession(selectionId: string, input: OfficialApiInput, idempotencyKey: string): Promise<RelaySessionConfirmationResult> {
    return this.dataCall(`/api/v1/relay-selections/${encodeURIComponent(selectionId)}/confirm`, "POST", RelaySessionConfirmationResultSchema, input, idempotencyKey);
  }
  renewRelaySession(sessionId: string, input: OfficialApiInput, idempotencyKey: string): Promise<RelaySessionRenewalResponse> {
    return this.dataCall(`/api/v1/relay-sessions/${encodeURIComponent(sessionId)}/renew`, "POST", RelaySessionRenewalResponseSchema, input, idempotencyKey);
  }

  private async dataCall<T>(path: string, method: string, schema: z.ZodType<T>, input?: OfficialApiInput, idempotencyKey?: string): Promise<T> {
    const body = await this.call<unknown>(path, {
      method,
      ...(input ? { body: JSON.stringify(input) } : method === "GET" ? {} : { body: "{}" }),
      ...(idempotencyKey ? { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } } : {}),
    });
    return responseData(schema, body);
  }

  private async publicCall<T>(path: string, input: OfficialApiInput, schema: z.ZodType<T>): Promise<T> {
    const response = await this.request(`${this.origin}${path}`, { method: "POST", headers: { "content-type": "application/json", ...this.requestHeaders() }, body: JSON.stringify(input), credentials: "omit", redirect: "error" });
    const body: unknown = await response.json();
    if (!response.ok) throw officialClientError(body, response.status);
    return responseData(schema, body);
  }
}

function responseData<T>(schema: z.ZodType<T>, body: unknown): T {
  return z.object({ data: schema }).parse(body).data;
}
