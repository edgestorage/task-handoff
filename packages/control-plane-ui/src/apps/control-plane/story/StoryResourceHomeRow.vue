<template>
  <li class="story-resource-home-row">
    <Button
      type="button"
      variant="ghost"
      class="story-resource-home-row-open"
      :title="title ?? label"
      :disabled="disabled"
      :draggable="reorderable || undefined"
      :aria-keyshortcuts="reorderable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined"
      @click="emit('open')"
      @keydown="handleReorderKey"
    >
      <span class="story-resource-home-row-icon"><slot name="icon" /></span>
      <span class="story-resource-home-row-copy"><span class="story-resource-home-row-label">{{ label }}</span></span>
    </Button>
    <Button
      type="button"
      variant="link"
      size="icon-sm"
      class="story-resource-home-row-favorite"
      :data-favorited="favorite || undefined"
      :disabled="favoriteDisabled"
      :aria-label="favoriteLabel"
      :title="favoriteDisabled ? t('stories.resources.websiteFavoritesFull') : favoriteLabel"
      @click="emit('toggleFavorite')"
    >
      <Star :size="14" aria-hidden="true" />
    </Button>
  </li>
</template>

<script setup lang="ts">
import { Star } from "@lucide/vue";
import { computed, nextTick } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";

const props = defineProps<{ label: string; title?: string; disabled?: boolean; favorite: boolean; favoriteDisabled?: boolean; reorderable?: boolean }>();
const emit = defineEmits<{ open: []; toggleFavorite: []; move: [direction: -1 | 1] }>();
const { t } = useI18n();
const favoriteLabel = computed(() => t(props.favorite ? "stories.resources.removeFavorite" : "stories.resources.addFavorite", { label: props.label }));

async function handleReorderKey(event: KeyboardEvent) {
  if (!props.reorderable || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  const button = event.currentTarget as HTMLButtonElement;
  emit("move", event.key === "ArrowUp" ? -1 : 1);
  await nextTick();
  if (button.isConnected) button.focus();
}
</script>

<style scoped>
.story-resource-home-row { --favorite-hit-size:28px; --favorite-inset:4px; --favorite-reserve:calc(var(--favorite-hit-size) + var(--favorite-inset) + 4px - var(--story-resource-row-inset)); position:relative; display:grid; min-width:0; border-radius:7px; background:var(--story-resource-row-background, transparent); }
.story-resource-home-row:hover, .story-resource-home-row:focus-within { background:var(--surface-hover); }
.story-resource-home-row-open { width:100%; min-width:0; height:34px; justify-content:flex-start; gap:8px; border-radius:inherit; padding:0 var(--story-resource-row-inset); background:transparent; color:var(--text); font-size:13px; text-align:start; }
.story-resource-home-row-icon { display:flex; flex:none; color:var(--text-muted); }
.story-resource-home-row-copy { flex:auto; min-width:0; }
.story-resource-home-row-label { display:block; max-inline-size:calc(100% - var(--favorite-reserve)); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:400; }
.story-resource-home-row-open[draggable="true"] { cursor:grab; }
.story-resource-home-row-open[draggable="true"]:active { cursor:grabbing; }
.story-resource-home-row-favorite { position:absolute; z-index:1; inset-inline-end:var(--favorite-inset); inset-block:0; width:var(--favorite-hit-size); height:var(--favorite-hit-size); margin-block:auto; padding:0; background:transparent; color:var(--text-muted); }
.story-resource-home-row-favorite > svg { width:14px; height:14px; }
.story-resource-home-row-favorite[data-favorited] { color:var(--brand-accent); }
.story-resource-home-row-favorite[data-favorited] > svg { fill:currentColor; }
.story-resource-home-row-favorite:hover, .story-resource-home-row-favorite:focus-visible { color:var(--text-strong); }
@media (hover: hover) {
  .story-resource-home-row:not(:hover):not(:focus-within) { --favorite-reserve:0px; }
  .story-resource-home-row-label { transition:max-inline-size 140ms ease; }
  .story-resource-home-row-favorite { opacity:0; pointer-events:none; transition:color 120ms ease, opacity 90ms ease; }
  .story-resource-home-row:hover .story-resource-home-row-favorite,
  .story-resource-home-row:focus-within .story-resource-home-row-favorite { opacity:1; pointer-events:auto; transition-delay:0ms, 90ms; }
}
@media (prefers-reduced-motion: reduce) {
  .story-resource-home-row-label, .story-resource-home-row-favorite { transition:none; }
}
</style>
