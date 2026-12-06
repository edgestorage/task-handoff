import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER } from "@task-handoff/protocol/ai-sessions";

type HeaderValue = string | string[] | undefined;

export function trustedAiSessionSenderControlPlaneId(input: {
  headers: Record<string, HeaderValue>;
  authenticatedControlPlaneId?: string;
  localManagerAuth: boolean;
}) {
  // The authenticated HMAC pairing is authoritative. Its canonical identity is
  // the local Control Plane installation id; never let a signed caller replace
  // it with a header value.
  if (input.authenticatedControlPlaneId) return input.authenticatedControlPlaneId;
  if (!input.localManagerAuth) return undefined;
  const value = input.headers[AI_SESSION_SENDER_CONTROL_PLANE_HEADER];
  const normalized = (Array.isArray(value) ? value[0] : value)?.trim();
  return normalized && normalized.length <= 160 ? normalized : undefined;
}
