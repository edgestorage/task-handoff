<template>
  <Popover :open="suggestionsOpen" @update:open="setSuggestionsOpen">
    <PopoverAnchor as-child>
      <form ref="addressAnchor" class="browser-address-form" data-floating-dock-dismiss-focus :data-home="home || undefined" :aria-label="t('sessions.browser.address')" @submit.prevent="submitAddress">
        <Globe2 class="browser-address-icon" :size="home ? 19 : 14" aria-hidden="true" />
        <Input
          :model-value="address"
          class="browser-address-input focus-visible:ring-0"
          inputmode="url"
          autocomplete="off"
          autocapitalize="none"
          :spellcheck="false"
          role="combobox"
          aria-autocomplete="list"
          :aria-expanded="suggestionsOpen"
          :aria-controls="suggestionsOpen ? suggestionsListId : undefined"
          :aria-activedescendant="suggestionsOpen && activeSuggestion ? suggestionOptionId(activeSuggestionIndex) : undefined"
          :aria-label="t('sessions.browser.address')"
          :aria-invalid="invalid || undefined"
          :aria-describedby="errorId"
          :placeholder="home ? t('stories.resources.addressPlaceholder') : undefined"
          @focus="handleAddressFocus"
          @update:model-value="handleAddressInput"
          @keydown="handleAddressKeydown"
        />
        <Button v-if="home" type="submit" variant="ghost" size="icon-sm" class="browser-address-go" :disabled="!address.trim() && !activeSuggestion" :aria-label="t('common.actions.open')" :title="t('common.actions.open')">
          <ArrowRight :size="16" aria-hidden="true" />
        </Button>
        <span v-if="$slots.trailing" class="browser-address-trailing" @pointerdown="setSuggestionsOpen(false)" @focusin="setSuggestionsOpen(false)">
          <slot name="trailing" />
        </span>
      </form>
    </PopoverAnchor>
    <PopoverContent
      class="w-[var(--reka-popover-trigger-width)] max-w-[var(--reka-popover-content-available-width)] overflow-hidden rounded-lg border-[color:var(--line)] bg-[var(--surface-inset)] p-1"
      align="start"
      side="bottom"
      :side-offset="5"
      :collision-padding="8"
      @open-auto-focus.prevent
      @close-auto-focus.prevent
      @interact-outside="handleSuggestionsInteractOutside"
    >
      <ScrollArea class="browser-address-suggestions-scroll" :horizontal="false">
        <div :id="suggestionsListId" class="browser-address-suggestions-list" role="listbox" :aria-label="t('sessions.browser.address')">
          <button
            v-for="(suggestion, index) in suggestions"
            :id="suggestionOptionId(index)"
            :key="suggestion.id"
            type="button"
            role="option"
            tabindex="-1"
            class="browser-address-suggestion"
            :aria-selected="activeSuggestionIndex === index"
            @pointerdown.prevent
            @pointerenter="activeSuggestionIndex = index"
            @click="openAddress(suggestion.url)"
          >
            <Globe2 v-if="suggestion.kind === 'typed'" :size="14" aria-hidden="true" />
            <Pin v-else-if="suggestion.kind === 'pinned'" :size="14" aria-hidden="true" />
            <BrowserTabIcon v-else-if="suggestion.faviconDataUrl" :src="suggestion.faviconDataUrl" :size="14" />
            <History v-else :size="14" aria-hidden="true" />
            <span class="browser-address-suggestion-copy"><span>{{ suggestion.title }}</span><small>{{ suggestion.url }}</small></span>
          </button>
        </div>
      </ScrollArea>
    </PopoverContent>
  </Popover>
</template>

<script setup lang="ts">
import { ArrowRight, Globe2, History, Pin } from "@lucide/vue";
import { computed, nextTick, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import BrowserTabIcon from "../shared/BrowserTabIcon.vue";
import { browserAddressSuggestions, type PinnedBrowserShortcut, type RecentBrowserPage } from "./browserAddressSuggestions";
import { browserDestination, useBrowserPreferences } from "./browserPreferences";

const props = defineProps<{ pinned: readonly PinnedBrowserShortcut[]; recent: readonly RecentBrowserPage[]; home?: boolean; inactive?: boolean; invalid?: boolean; errorId?: string }>();
const address = defineModel<string>({ required: true });
const emit = defineEmits<{ submit: [address: string] }>();
const { t } = useI18n();
const addressAnchor = ref<HTMLFormElement>();
const showSuggestions = ref(false);
const activeSuggestionIndex = ref(-1);
const suggestionsListId = useId();
const preferences = useBrowserPreferences();
const suggestions = computed(() => browserAddressSuggestions(props.pinned, preferences.value.suggest ? props.recent : [], address.value)
  .map(item => item.kind === "typed" ? { ...item, url: destination(address.value) } : item));
function destination(value: string) {
  try { return browserDestination(value, preferences.value); }
  catch { return value; }
}
const suggestionsOpen = computed(() => showSuggestions.value && !props.inactive && suggestions.value.length > 0);
const activeSuggestion = computed(() => suggestionsOpen.value ? suggestions.value[activeSuggestionIndex.value] : undefined);

watch(() => props.inactive, (inactive) => {
  if (inactive) setSuggestionsOpen(false);
});

function setSuggestionsOpen(open: boolean) {
  showSuggestions.value = open;
  if (!open) activeSuggestionIndex.value = -1;
}

function handleSuggestionsInteractOutside(event: Event) {
  const target = event.target;
  if (target instanceof Node && addressAnchor.value?.contains(target)) event.preventDefault();
}

function handleAddressFocus(event: FocusEvent) {
  (event.currentTarget as HTMLInputElement).select();
  activeSuggestionIndex.value = -1;
  setSuggestionsOpen(true);
}

function handleAddressInput(value: string | number) {
  address.value = String(value);
  activeSuggestionIndex.value = 0;
  setSuggestionsOpen(true);
}

function handleAddressKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "l") {
    event.preventDefault();
    focusAddress();
  } else if (event.key === "Escape" && suggestionsOpen.value) {
    event.preventDefault();
    setSuggestionsOpen(false);
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const count = suggestions.value.length;
    if (!count) return;
    event.preventDefault();
    const offset = event.key === "ArrowDown" ? 1 : -1;
    const index = activeSuggestion.value ? (activeSuggestionIndex.value + offset + count) % count : (offset > 0 ? 0 : count - 1);
    activeSuggestionIndex.value = index;
    setSuggestionsOpen(true);
    void nextTick(() => document.getElementById(suggestionOptionId(index))?.scrollIntoView?.({ block: "nearest" }));
  } else if (event.key === "Tab") {
    if (!event.shiftKey && activeSuggestion.value) {
      event.preventDefault();
      address.value = activeSuggestion.value.url;
    }
    setSuggestionsOpen(false);
  }
}

function submitAddress() {
  openAddress(activeSuggestion.value?.url || destination(address.value));
}

function openAddress(value: string) {
  setSuggestionsOpen(false);
  if (value.trim()) emit("submit", value);
}

function focusAddress() {
  if (props.inactive) return;
  const input = addressAnchor.value?.querySelector("input");
  input?.focus();
  input?.select();
  setSuggestionsOpen(true);
}

function suggestionOptionId(index: number) {
  return `${suggestionsListId}-option-${index}`;
}

defineExpose({ focusAddress });
</script>

<style scoped>
.browser-address-form { display:flex; min-width:0; height:30px; flex:1; align-items:center; gap:7px; border:1px solid var(--line); border-radius:6px; padding:0 9px; background:var(--surface-inset); box-shadow:0 0 0 0 transparent; transition:border-color 160ms ease,box-shadow 180ms ease; }
.browser-address-form:not([data-home]):focus-within { border-color:var(--brand-accent); box-shadow:0 0 0 2px var(--brand-accent-soft); }
.browser-address-form[data-home] { min-height:46px; height:auto; gap:10px; border-radius:24px; padding:4px 6px 4px 14px; box-shadow:var(--shadow-soft),0 0 0 0 transparent; }
.browser-address-form[data-home]:focus-within { border-color:color-mix(in srgb,var(--brand-accent) 44%,var(--line)); background:var(--surface-inset); box-shadow:var(--shadow-soft),0 0 0 3px var(--brand-accent-soft); }
.browser-address-icon { flex:none; color:var(--text-muted); }
.browser-address-trailing { display:flex; flex:none; margin-inline-end:-7px; }
.browser-address-input { flex:1; min-width:0; height:100%; border:0; border-radius:0; padding:0; background:transparent; box-shadow:none; color:var(--text); font-size:13px; }
.browser-address-input:focus-visible { box-shadow:none; }
.browser-address-form[data-home] .browser-address-input { height:34px; font-size:14px; }
.browser-address-go { flex:none; border-radius:50%; background:var(--brand-accent-soft); color:var(--text); }
.browser-address-suggestions-scroll :deep([data-task-handoff-scroll-viewport]) { max-height:min(320px,calc(var(--reka-popover-content-available-height) - 10px)); }
.browser-address-suggestions-list { display:grid; gap:2px; }
.browser-address-suggestion { display:grid; width:100%; min-width:0; grid-template-columns:16px minmax(0,1fr); align-items:center; gap:6px; border:0; border-radius:calc(var(--radius) - 4px); padding:4px 6px; background:transparent; color:var(--text-muted); cursor:pointer; text-align:start; }
.browser-address-suggestion[aria-selected="true"] { background:var(--surface-hover); color:var(--text); }
.browser-address-suggestion-copy { display:grid; min-width:0; }
.browser-address-suggestion-copy > span, .browser-address-suggestion-copy > small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; letter-spacing:0; }
.browser-address-suggestion-copy > span { color:var(--text); font-size:13px; font-weight:400; }
.browser-address-suggestion-copy > small { color:var(--text-muted); font-size:12px; font-weight:400; }
@media (prefers-reduced-motion: reduce) { .browser-address-form { transition:none; } }
</style>
