import type { InjectionKey } from "vue";
import type { AiSessionActionResponse } from "@task-handoff/protocol/ai-sessions";

type RenderedPrompt = {
  sessionId: string;
  turnId: string;
  messageId?: string;
  hasAttachments: boolean;
  row: HTMLElement;
};

export const conversationSendPromptKey: InjectionKey<{
  motion: ReturnType<typeof createConversationSendMotion>;
  following: () => boolean;
}> = Symbol("conversation-send-prompt");

const easing = "cubic-bezier(0.22, 1, 0.36, 1)";

export function createConversationSendMotion() {
  let pending: {
    sessionId: string;
    previousTurnId?: string;
    receipt?: AiSessionActionResponse;
    prompt?: RenderedPrompt;
    renderedAt?: number;
  } | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let motions: Animation[] = [];

  function cancel() {
    clearTimeout(expiry);
    pending = undefined;
    for (const motion of motions) motion.cancel();
    motions = [];
  }

  function play() {
    const { prompt, receipt, renderedAt } = pending ?? {};
    if (!prompt || !receipt || !prompt.row.isConnected) return;
    if (receipt.turnId && receipt.turnId !== prompt.turnId) return;
    if (receipt.messageId && prompt.messageId && receipt.messageId !== prompt.messageId) return;
    if (!receipt.turnId && receipt.messageId !== prompt.messageId) return;
    const bubble = prompt.row.querySelector<HTMLElement>(".ai-session-timeline-message");
    if (!bubble) return;
    cancel();
    if (renderedAt !== undefined && performance.now() - renderedAt > 80) return;
    if (!bubble.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const large = prompt.hasAttachments || bubble.offsetHeight > 100;
    motions.push(bubble.animate([
      { opacity: 0, transform: large ? "translateY(10px)" : "translateY(24px) scale(0.97)" },
      { opacity: 1, transform: "none" },
    ], { duration: 260, easing }));
  }

  function begin(sessionId: string, previousTurnId?: string) {
    cancel();
    const attempt = { sessionId, previousTurnId };
    pending = attempt;
    return (receipt: AiSessionActionResponse) => {
      if (pending !== attempt) return;
      if (receipt.sessionId !== sessionId || receipt.action !== "send" || (!receipt.turnId && !receipt.messageId)) {
        cancel();
        return;
      }
      pending.receipt = receipt;
      expiry = setTimeout(cancel, 3000);
      play();
    };
  }

  function rendered(prompt: RenderedPrompt) {
    if (!pending || prompt.sessionId !== pending.sessionId || prompt.turnId === pending.previousTurnId) return;
    if (pending.prompt?.row !== prompt.row || pending.prompt.turnId !== prompt.turnId) pending.renderedAt = performance.now();
    pending.prompt = prompt;
    play();
  }

  function entering(sessionId: string, turnId: string) {
    return pending?.sessionId === sessionId && turnId !== pending.previousTurnId
      && (!pending.receipt?.turnId || pending.receipt.turnId === turnId);
  }

  function sendingFrom(sessionId: string, turnId: string) {
    return pending?.sessionId === sessionId && pending.previousTurnId === turnId;
  }

  return { begin, rendered, entering, sendingFrom, cancel };
}
