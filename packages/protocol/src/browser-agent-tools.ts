import { z } from "zod";

export const BROWSER_AGENT_TOOL_NAMES = ["browser_cdp_access"] as const;

export const BrowserAgentToolNameSchema = z.enum(BROWSER_AGENT_TOOL_NAMES);
export type BrowserAgentToolName = z.infer<typeof BrowserAgentToolNameSchema>;

export const BROWSER_CDP_ACCESS_DESCRIPTION = "Request embedded browser CDP access. If pending, ask for approval and retry after approval. On granted, GET /json/version (browser) or /json/list (tabs) at httpEndpoint with Authorization: Bearer <token> or ?token=<token>. Reuse returned CDP WebSocket URLs with their token. Use expiresInSeconds for remaining validity, not local time vs UTC expiresAt. Revocation or Session closure ends access early.";

export const BROWSER_AGENT_TOOL_DESCRIPTIONS: Record<BrowserAgentToolName, string> = {
  browser_cdp_access: BROWSER_CDP_ACCESS_DESCRIPTION,
};
