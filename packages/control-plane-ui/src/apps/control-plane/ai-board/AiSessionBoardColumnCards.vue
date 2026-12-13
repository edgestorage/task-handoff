<template>
  <div class="ai-board-virtual-cards" :style="{ height: `${totalHeight}px` }">
    <div
      v-for="{ card, offset } in renderedCards"
      :key="card.key"
      class="ai-board-virtual-card"
      :style="{ top: `${offset}px` }"
      @focusin="focusedCardKey = card.key"
      @focusout="onCardFocusOut($event, card.key)"
    >
      <slot :card="card" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { defaultRangeExtractor, observeElementOffset, useVirtualizer } from "@tanstack/vue-virtual";
import { computed, ref } from "vue";
import { AI_BOARD_CARD_HEIGHT, type AiBoardCard } from "./aiBoardTypes";

const props = defineProps<{
  cards: AiBoardCard[];
  scrollElement: HTMLElement | null;
  scrollMargin: number;
}>();

defineSlots<{ default(props: { card: AiBoardCard }): unknown }>();

const focusedCardKey = ref<string>();
const focusedIndex = computed(() => focusedCardKey.value === undefined
  ? -1
  : props.cards.findIndex((card) => card.key === focusedCardKey.value));

function onCardFocusOut(event: FocusEvent, key: string) {
  const row = event.currentTarget as HTMLElement;
  if (focusedCardKey.value === key && (!(event.relatedTarget instanceof Node) || !row.contains(event.relatedTarget))) {
    focusedCardKey.value = undefined;
  }
}

const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(computed(() => {
  const { cards, scrollElement, scrollMargin } = props;
  const pinnedIndex = focusedIndex.value;
  return {
    count: cards.length,
    estimateSize: () => AI_BOARD_CARD_HEIGHT,
    gap: 8,
    getItemKey: (index) => cards[index].key,
    getScrollElement: () => scrollElement,
    observeElementOffset: (instance, notify) => {
      if (instance.scrollElement) notify(instance.scrollElement.scrollTop, false);
      return observeElementOffset(instance, notify);
    },
    overscan: 2,
    rangeExtractor: (range) => {
      const indices = defaultRangeExtractor(range);
      return pinnedIndex < 0 || indices.includes(pinnedIndex)
        ? indices
        : [...indices, pinnedIndex].sort((left, right) => left - right);
    },
    scrollMargin,
    scrollToFn: () => {},
  };
}));

const totalHeight = computed(() => virtualizer.value.getTotalSize());
const renderedCards = computed(() => virtualizer.value.getVirtualItems().flatMap((item) => {
  const card = props.cards[item.index];
  return card ? [{ card, offset: item.start - props.scrollMargin }] : [];
}));
</script>

<style scoped>
.ai-board-virtual-cards {
  position: relative;
  overflow-anchor: none;
}

.ai-board-virtual-card {
  position: absolute;
  inset-inline: 0;
}
</style>
