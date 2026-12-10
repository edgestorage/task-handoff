<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="workbench-search-dialog flex max-w-none flex-col gap-0 overflow-hidden rounded-xl p-0"
      overlay-class="workbench-search-overlay bg-transparent"
      :style="{ height: 'min(70dvh, 640px)', maxHeight: 'calc(100dvh - 24px)' }"
      @open-auto-focus="focusInput"
      @close-auto-focus="emit('restoreFocus', $event)"
    >
      <DialogTitle class="sr-only">{{ t('navigation.search.title') }}</DialogTitle>
      <DialogDescription class="sr-only">{{ t('navigation.search.description') }}</DialogDescription>
      <Command ref="command" class="workbench-search-command" :highlight-on-hover="true">
        <div class="workbench-search-field" ref="field">
          <ListboxFilter
            :model-value="query"
            :placeholder="t('navigation.search.title')"
            :aria-label="t('navigation.search.title')"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            :aria-controls="listId"
            autocomplete="off"
            @update:model-value="emit('update:query', $event)"
          />
        </div>
        <ScrollArea class="workbench-search-results" :horizontal="false">
          <CommandList :id="listId" :scrollable="false" :aria-label="t('navigation.search.results')">
            <CommandGroup v-for="group in groups" :key="group.category" :heading="group.title">
              <CommandItem v-for="item in group.items" :key="item.id" :value="item.id" @select="emit('activate', item.id)">
                <component :is="icons[group.category]" aria-hidden="true" />
                <span class="workbench-search-label" :title="item.title">{{ item.title }}</span>
                <span v-if="item.detail" class="workbench-search-detail" :title="item.detail">{{ item.detail }}</span>
              </CommandItem>
            </CommandGroup>
          </CommandList>
          <p v-if="status" class="workbench-search-status" role="status">{{ status }}</p>
        </ScrollArea>
      </Command>
      <div v-if="historyAvailable" class="workbench-search-history">
        <Button variant="ghost" size="sm" :disabled="historyBusy" @click="emit('searchHistory')">
          <History aria-hidden="true" />{{ t('navigation.search.searchHistory') }}
        </Button>
        <p v-if="historyStatus" class="workbench-search-history-status" role="status">{{ historyStatus }}</p>
      </div>
      <ToggleGroup
        class="workbench-search-categories"
        type="single"
        :model-value="category"
        :aria-label="t('navigation.search.categories')"
        @update:model-value="selectCategory"
      >
        <ToggleGroupItem v-for="option in categories" :key="option" :value="option" size="sm" class="workbench-search-category px-2 text-[13px]">
          <component :is="icons[option]" aria-hidden="true" />
          {{ t(`navigation.search.category.${option}`) }}
        </ToggleGroupItem>
      </ToggleGroup>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { File, History, LayoutGrid, MessageSquare, Zap } from "@lucide/vue";
import { ListboxFilter } from "reka-ui";
import { nextTick, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { createWorkbenchHighlightIntent, type SearchCategory, type SearchGroup } from "./workbenchSearch";

const props = defineProps<{ open: boolean; query: string; category: SearchCategory; categories: SearchCategory[]; groups: SearchGroup[]; status: string; historyAvailable?: boolean; historyBusy?: boolean; historyStatus?: string }>();
const emit = defineEmits<{
  "update:open": [open: boolean];
  "update:query": [query: string];
  "update:category": [category: SearchCategory];
  activate: [id: string];
  searchHistory: [];
  restoreFocus: [event: Event];
}>();
const { t } = useI18n();
const listId = useId();
const icons = { all: LayoutGrid, actions: Zap, sessions: MessageSquare, files: File, history: History };
const field = ref<HTMLElement>();
const command = ref<InstanceType<typeof Command>>();
const highlightIntent = createWorkbenchHighlightIntent();

function selectCategory(next: unknown) {
  const match = props.categories.find((option) => option === next);
  if (match) emit("update:category", match);
}

function focusInput(event: Event) {
  event.preventDefault();
  field.value?.querySelector("input")?.focus();
  requestFirstResultHighlight();
}

function highlightFirstResultWhenReady() {
  if (!props.open || !command.value || !highlightIntent.consume(props.groups.length > 0)) return;
  command.value.highlightFirstItem();
}

function requestFirstResultHighlight() {
  if (!props.open) return;
  highlightIntent.request();
  void nextTick(highlightFirstResultWhenReady);
}

watch(() => props.open, (open) => {
  if (!open) {
    highlightIntent.reset();
    return;
  }
  requestFirstResultHighlight();
}, { flush: "post" });

watch([() => props.query, () => props.category], requestFirstResultHighlight, { flush: "post" });

watch(() => props.groups.map((group) => group.items.map((item) => item.id).join("\u0000")).join("\u0001"), () => {
  void nextTick(highlightFirstResultWhenReady);
}, { flush: "post" });
</script>

<style scoped>
:global(div.workbench-search-dialog) {
  width: min(760px, calc(100vw - 40px));
  max-width: calc(100vw - 40px);
  border: 0;
  background: var(--surface-overlay);
  background: color-mix(in srgb, var(--surface-overlay) 85%, transparent);
  box-shadow: 0 24px 80px -28px rgb(0 0 0 / 38%);
  -webkit-backdrop-filter: blur(6px) saturate(1.4);
  backdrop-filter: blur(6px) saturate(1.4);
}
@media (prefers-reduced-transparency: reduce) {
  :global(div.workbench-search-dialog) {
    background: var(--surface-overlay);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  :global(div.workbench-search-dialog) { background: var(--surface-overlay); }
}
.workbench-search-command { min-height: 0; background: transparent; }
.workbench-search-field { position: relative; flex-shrink: 0; padding: 0 18px; }
.workbench-search-field::after { position: absolute; right: 8px; bottom: 0; left: 8px; height: 1px; background: hsl(var(--border)); content: ""; }
.workbench-search-field input { display: block; width: 100%; height: 54px; color: inherit; background: transparent; outline: none; font-size: 16px; }
.workbench-search-results { flex: 1; min-height: 0; }
.workbench-search-results :deep([role="option"]) { display: flex; min-height: 34px; margin-inline: 5px; cursor: pointer; }
.workbench-search-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }
.workbench-search-detail { max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: hsl(var(--muted-foreground)); font-weight: 400; }
.workbench-search-status { padding: 12px 16px; color: hsl(var(--muted-foreground)); font-size: 13px; }
.workbench-search-history { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 5px 10px; border-top: 1px solid hsl(var(--border)); }
.workbench-search-history :deep(button) { font-weight: 400; }
.workbench-search-history-status { color: hsl(var(--muted-foreground)); font-size: 12px; }
.workbench-search-categories { position: relative; display: flex; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-start; gap: 3px; padding: 4px; }
.workbench-search-categories::before { position: absolute; top: 0; right: 8px; left: 8px; height: 1px; background: hsl(var(--border)); content: ""; }
.workbench-search-categories :deep(.workbench-search-category) { font-weight: 400; }
.workbench-search-categories :deep(.workbench-search-category[data-state="off"]:hover) { background: var(--surface-hover); color: var(--text-strong); }
.workbench-search-categories :deep(.workbench-search-category[data-state="on"]) { background: var(--surface-active); color: var(--text-strong); font-weight: 500; }
.workbench-search-categories :deep(.workbench-search-category:focus-visible) { background: var(--surface-active); color: var(--text-strong); }
@media (max-width: 680px) {
  :global(div.workbench-search-dialog) { width: calc(100vw - 24px); max-width: calc(100vw - 24px); }
}
</style>

<style>
.workbench-search-overlay[data-state="open"] {
  animation: workbench-search-overlay-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
.workbench-search-overlay[data-state="closed"] {
  animation: workbench-search-overlay-out 140ms ease-in;
}
div.workbench-search-dialog[data-state="open"] {
  animation: workbench-search-dialog-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
div.workbench-search-dialog[data-state="closed"] {
  animation: workbench-search-dialog-out 140ms ease-in;
}
.workbench-search-overlay[data-state="open"]::before {
  animation: workbench-search-hole-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
.workbench-search-overlay[data-state="closed"]::before {
  animation: workbench-search-hole-out 140ms ease-in;
}
@keyframes workbench-search-overlay-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes workbench-search-overlay-out {
  from { opacity: 1; }
  to { opacity: 0; }
}
@keyframes workbench-search-dialog-in {
  from { opacity: 0; transform: translate(-50%, calc(-50% + 10px)) scale(0.97); }
  to { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}
@keyframes workbench-search-dialog-out {
  from { opacity: 1; transform: translate(-50%, -50%) scale(1); }
  to { opacity: 0; transform: translate(-50%, calc(-50% + 10px)) scale(0.97); }
}
@keyframes workbench-search-hole-in {
  from { transform: translate(-50%, calc(-50% + 10px)) scale(0.97); }
  to { transform: translate(-50%, -50%) scale(1); }
}
@keyframes workbench-search-hole-out {
  from { transform: translate(-50%, -50%) scale(1); }
  to { transform: translate(-50%, calc(-50% + 10px)) scale(0.97); }
}
.workbench-search-overlay::before {
  position: fixed;
  top: 50%;
  left: 50%;
  width: min(760px, calc(100vw - 40px));
  height: min(70dvh, 640px, calc(100dvh - 24px));
  border-radius: 12px;
  box-shadow: 0 0 0 100vmax rgb(0 0 0 / 20%);
  content: "";
  pointer-events: none;
  transform: translate(-50%, -50%);
}
@media (max-width: 680px) {
  .workbench-search-overlay::before { width: calc(100vw - 24px); }
}
</style>
