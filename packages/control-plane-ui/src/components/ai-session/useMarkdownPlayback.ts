import { createSharedComposable, useDocumentVisibility } from "@vueuse/core";
import { useSmoothMarkdownStream } from "markstream-vue";
import { ref, watch, type Ref } from "vue";

const usePageVisibility = createSharedComposable(useDocumentVisibility);
const maxLiveBacklog = 120;
const maxFinishingBacklog = 48;

export function useMarkdownPlayback(
  sourceKey: Readonly<Ref<string>>,
  receivedContent: Readonly<Ref<string>>,
  sourceStreaming: Readonly<Ref<boolean>>,
) {
  const visibility = usePageVisibility();
  const revealEnabled = ref(false);
  const pacing = useSmoothMarkdownStream({
    minCharsPerSecond: 30,
    maxCharsPerSecond: 240,
    targetLatencyMs: 240,
    catchUpLatencyMs: 160,
    catchUpThreshold: 48,
    maxCommitFps: 30,
    maxCharsPerCommit: 12,
    startDelayMs: 0,
    flushOnFinish: false,
  });

  watch(
    [sourceKey, receivedContent, sourceStreaming, visibility],
    ([key, content, streaming, page], [previousKey, previousContent, wasStreaming, previousPage]) => {
      if (page === "hidden" && previousPage === "hidden") return;
      const backlog = content.length - pacing.visible.value.length;
      if (page !== "visible" || previousPage !== "visible" || key !== previousKey
        || !wasStreaming || !content.startsWith(previousContent)
        || backlog > (streaming ? maxLiveBacklog : maxFinishingBacklog)) {
        revealEnabled.value = false;
        pacing.reset(content);
        if (!streaming) pacing.finish({ flush: true });
        return;
      }

      if (content.length > previousContent.length) {
        revealEnabled.value = true;
        pacing.enqueue(content.slice(previousContent.length));
      }
      if (!streaming) pacing.finish();
    },
    { immediate: true },
  );

  return { displayContent: pacing.visible, pacingFinal: pacing.final, revealEnabled };
}
