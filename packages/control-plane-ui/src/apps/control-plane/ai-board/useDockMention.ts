import { computed, ref, watch, type Ref } from "vue";
import { composerHoverMentionSupported } from "../../../components/ai-session/hoverMention.ts";
import { insertMentionCandidate, withoutAutomaticMention, type AiSessionMentionBinding, type ComposerMentionCandidate } from "../../../components/ai-session/mentions.ts";
import type { AiSessionMentionContext } from "../../../components/ai-session/useAiSessionMentions";

export function useDockMention(input: {
  value: Ref<string>;
  bindings: Ref<AiSessionMentionBinding[]>;
  candidate: () => ComposerMentionCandidate | undefined;
  context: () => AiSessionMentionContext | undefined;
  trigger: () => string;
  editing: () => boolean;
}) {
  const { value: text, bindings } = input;
  const automaticId = ref<string>();
  const userDraft = computed(() => withoutAutomaticMention(text.value, bindings.value, automaticId.value));
  const hasUserText = computed(() => Boolean(userDraft.value.value.trim()));
  const candidate = computed(() => {
    const current = input.candidate();
    return current && composerHoverMentionSupported(current, input.context()) ? current : undefined;
  });
  let appliedKey = "";

  function sync() {
    if (input.editing()) return;
    const context = input.context();
    const current = candidate.value;
    const key = JSON.stringify([context?.kind === "session" ? context.sessionId : "", current?.path]);
    if (key === appliedKey) {
      const existing = bindings.value.find((item) => item.id === automaticId.value);
      if (!current || !existing || userDraft.value.value || (existing.reference.name === current.name && existing.token.startsWith(input.trigger()))) return;
    }
    appliedKey = key;
    const draft = userDraft.value;
    automaticId.value = undefined;
    if (!current || draft.bindings.some((binding) => binding.reference.path === current.path)) {
      text.value = draft.value;
      bindings.value = draft.bindings;
      return;
    }
    const { binding, inserted } = insertMentionCandidate({ value: "", cursor: 0, trigger: input.trigger(), candidate: current });
    if (!binding) return;
    automaticId.value = binding.id;
    text.value = inserted + draft.value;
    bindings.value = [binding, ...draft.bindings.map((item) => ({
      ...item, start: item.start + inserted.length, end: item.end + inserted.length,
    }))];
  }

  watch([input.context, candidate, input.editing, input.trigger], sync, { immediate: true });

  function reset() {
    appliedKey = "";
    text.value = "";
    bindings.value = [];
    sync();
  }

  return { automaticId, userDraft, hasUserText, reset };
}
