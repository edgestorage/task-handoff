import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER } from "@task-handoff/protocol/ai-sessions";

type HeaderValue = string | string[] | undefined;

/**
 * Reads the internal sender provenance header. Node-agent replaces any caller
 * value with the authenticated HMAC pairing identity before this request
 * reaches the controlled instance; standalone local requests simply omit it.
 */
export function aiSessionSenderControlPlaneId(
  headers: Record<string, HeaderValue>,
): string | undefined {
  const value = headers[AI_SESSION_SENDER_CONTROL_PLANE_HEADER];
  const normalized = (Array.isArray(value) ? value[0] : value)?.trim();
  return normalized && normalized.length <= 160 ? normalized : undefined;
}
