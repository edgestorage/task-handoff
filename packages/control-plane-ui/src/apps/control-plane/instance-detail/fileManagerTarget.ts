import type { AiSessionSummary } from "../../../api/types";
import type { RepositoryWorkspaceTabTarget, SessionTab } from "../useInstanceSessions";

const APP_SESSION_TAB_KINDS: ReadonlySet<SessionTab["kind"]> = new Set(["terminal", "browser", "app", "logs"]);

export function fileManagerTargetForActiveSession(
  activeSession: SessionTab | undefined,
  selectedAiSession: Pick<AiSessionSummary, "id" | "cwdFolderId"> | undefined,
): RepositoryWorkspaceTabTarget | undefined {
  if (activeSession?.kind === "repository") {
    const sessionId = typeof activeSession.source?.sessionId === "string" ? activeSession.source.sessionId : "";
    if (sessionId) {
      const cwdFolderId = typeof activeSession.source?.cwdFolderId === "string" ? activeSession.source.cwdFolderId : "";
      return {
        initialView: "files",
        sessionId,
        sessionKind: activeSession.source?.sessionKind === "app-session" ? "app-session" : "ai-session",
        ...(cwdFolderId ? { cwdFolderId } : {}),
      };
    }
  }
  if (activeSession && APP_SESSION_TAB_KINDS.has(activeSession.kind)) {
    const sessionId = typeof activeSession.source?.id === "string" ? activeSession.source.id : activeSession.key;
    if (sessionId) return { initialView: "files", sessionId, sessionKind: "app-session" };
  }
  if (selectedAiSession) {
    return {
      initialView: "files",
      sessionId: selectedAiSession.id,
      sessionKind: "ai-session",
      ...(selectedAiSession.cwdFolderId ? { cwdFolderId: selectedAiSession.cwdFolderId } : {}),
    };
  }
  return undefined;
}
