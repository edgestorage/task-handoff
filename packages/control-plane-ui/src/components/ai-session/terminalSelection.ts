import type { InjectionKey } from "vue";
import { composerHoverMentionSupported } from "./hoverMention.ts";
import { insertMentionCandidate, withoutAutomaticMention, type AiSessionMentionBinding, type ComposerMentionCandidate } from "./mentions.ts";
import type { AiSessionMentionContext } from "./useAiSessionMentions";

type Destination = { instanceId: string; sessionId?: string; floating: boolean };
type Receiver = {
  context: () => AiSessionMentionContext | undefined;
  floating: () => boolean;
  append: (candidate: ComposerMentionCandidate, selection: string) => void;
};

export const terminalSelectionKey: InjectionKey<ReturnType<typeof createTerminalSelection>> = Symbol("terminal-selection");
export const restoreComposerDockKey: InjectionKey<() => void> = Symbol("restore-composer-dock");

export function createTerminalSelection(destination: () => Destination | undefined) {
  const receivers = new Set<Receiver>();
  function register(receiver: Receiver) {
    receivers.add(receiver);
    return () => receivers.delete(receiver);
  }

  function resolve(candidate: ComposerMentionCandidate) {
    const target = destination();
    if (!target) return;
    const matches = [...receivers].filter((receiver) => {
      if (receiver.floating() !== target.floating) return false;
      const context = receiver.context();
      return context?.instanceId === target.instanceId
        && (context.kind === "session" ? context.sessionId : undefined) === target.sessionId
        && composerHoverMentionSupported(candidate, context);
    });
    if (matches.length === 1) return { sessionId: target.sessionId, receiver: matches[0]! };
  }

  function prepare(candidate: ComposerMentionCandidate | undefined, selection: string) {
    if (candidate?.kind !== "terminal" || !selection.trim()) return;
    const initial = resolve(candidate);
    if (!initial) return;
    return () => {
      const current = resolve(candidate);
      if (current?.receiver !== initial.receiver || current.sessionId !== initial.sessionId) return false;
      current.receiver.append(candidate, selection);
      return true;
    };
  }
  return { register, prepare };
}

export function appendTerminalSelection(
  draft: { value: string; bindings: AiSessionMentionBinding[] }, automaticId: string | undefined,
  trigger: string, candidate: ComposerMentionCandidate, selection: string,
) {
  const manual = withoutAutomaticMention(draft.value, draft.bindings, automaticId);
  const prefix = manual.value && !manual.value.endsWith("\n") ? `${manual.value}\n` : manual.value;
  const text = selection.replace(/\r\n?/g, "\n");
  if (manual.bindings.some((binding) => binding.reference.path === candidate.path)) {
    return { value: prefix + text, bindings: manual.bindings };
  }
  const { binding } = insertMentionCandidate({ value: prefix, cursor: prefix.length, trigger, candidate });
  if (!binding) return;
  return { value: `${prefix}${binding.token}\n${text}`, bindings: [...manual.bindings, binding] };
}
