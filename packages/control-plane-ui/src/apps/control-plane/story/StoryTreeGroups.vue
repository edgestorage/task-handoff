<template>
  <template v-for="story in active" :key="storySortKey(story)">
    <slot :story="story" />
  </template>
  <Collapsible v-if="archived.length" v-model:open="open" class="story-archive-group">
    <CollapsibleTrigger as-child>
      <button type="button" class="story-archive-toggle">
        {{ t("stories.archived") }}
        <ChevronRight :size="14" aria-hidden="true" />
      </button>
    </CollapsibleTrigger>
    <CollapsibleContent v-if="open" class="story-archive-content">
      <template v-for="story in archived" :key="storySortKey(story)">
        <slot :story="story" />
      </template>
    </CollapsibleContent>
  </Collapsible>
</template>

<script setup lang="ts">
import { ChevronRight } from "@lucide/vue";
import type { Story } from "@task-handoff/protocol/stories";
import { useI18n } from "vue-i18n";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../../components/ui/collapsible";
import { storySortKey } from "./storySort";

defineProps<{ active: Story[]; archived: Story[] }>();
defineSlots<{ default(props: { story: Story }): unknown }>();
const open = defineModel<boolean>("open", { required: true });
const { t } = useI18n();
</script>

<style scoped>
.story-archive-group { margin-top:12px; }
.story-archive-toggle { display:flex; align-items:center; gap:4px; width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:6px; background:transparent; color:var(--text-muted); font-size:13px; font-weight:500; cursor:pointer; }
.story-archive-toggle svg { opacity:0; transition:opacity 120ms ease, transform 120ms ease; }
.story-archive-toggle[aria-expanded="true"] svg { transform:rotate(90deg); }
.story-archive-toggle:is(:hover,:focus-visible) svg { opacity:1; }
.story-archive-toggle:focus-visible { outline:2px solid var(--brand-accent); outline-offset:-2px; }
.story-archive-group .story-archive-content { overflow:visible; animation:none; transition:none; }
@media (hover:none) { .story-archive-toggle svg { opacity:1; } }
@media (prefers-reduced-motion:reduce) { .story-archive-toggle svg { transition:none; } }
</style>
