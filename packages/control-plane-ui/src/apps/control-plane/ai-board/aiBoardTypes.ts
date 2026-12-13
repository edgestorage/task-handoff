import type { AiSessionSummary, InstanceWithAiSessions } from "../../../api/types";
import type { SessionTab } from "../useInstanceSessions";

export const AI_BOARD_CARD_HEIGHT = 214;

export type AiBoardCard = {
  appTab: SessionTab;
  instance: InstanceWithAiSessions;
  key: string;
  session: AiSessionSummary;
};

export type AiBoardColumnKey = "running" | "waiting" | "idle-open" | "problem";
