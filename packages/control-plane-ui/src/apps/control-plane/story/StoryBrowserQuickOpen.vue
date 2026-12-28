<template>
  <section class="browser-quick-open" :aria-label="t('sessions.tabs.embeddedBrowser')">
    <BrowserAddressBar
      v-model="address"
      home
      :pinned="pinned"
      :recent="recent"
      :invalid="invalidAddress"
      :error-id="invalidAddress ? `${historyId}-address-error` : undefined"
      @update:model-value="invalidAddress = false"
      @submit="submitAddress"
    />
    <p v-if="invalidAddress" :id="`${historyId}-address-error`" class="browser-quick-open-error" role="alert">{{ t("sessions.browser.invalidUrl") }}</p>
    <div v-if="preferences.recent && recent.length" class="browser-quick-open-recent">
      <div class="browser-quick-open-recent-header">
        <h2><History :size="14" aria-hidden="true" />{{ t("sessions.browser.recent") }}</h2>
        <Button
          v-if="recent.length > RECENT_PREVIEW_LIMIT"
          type="button"
          variant="ghost"
          size="xs"
          class="browser-quick-open-history-toggle"
          :aria-expanded="showAllRecent"
          :aria-controls="historyId"
          @click="showAllRecent = !showAllRecent"
        >
          {{ t(showAllRecent ? "stories.resources.recentLess" : "stories.resources.recentMore") }}
          <ChevronDown :size="14" aria-hidden="true" />
        </Button>
      </div>
      <div :id="historyId" class="browser-quick-open-history-clip" :style="{ maxBlockSize: historyHeight }">
        <ul ref="historyList" class="browser-quick-open-history">
          <StoryResourceHomeRow
            v-for="(page, index) in recent"
            :key="page.url"
            :inert="(!showAllRecent && index >= RECENT_PREVIEW_LIMIT) || undefined"
            :label="page.title"
            :title="`${page.title}\n${page.url}`"
            :favorite="favoriteUrls.has(page.url)"
            :favorite-disabled="websiteFavoritesFull && !favoriteUrls.has(page.url)"
            @open="emit('open', page.url)"
            @toggle-favorite="emit('toggleFavorite', page.url, page.title)"
          >
            <template #icon>
              <BrowserTabIcon :src="page.faviconDataUrl" :size="14" />
            </template>
          </StoryResourceHomeRow>
        </ul>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ChevronDown, History } from "@lucide/vue";
import { useResizeObserver } from "@vueuse/core";
import { computed, ref, useId, watchPostEffect } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import BrowserAddressBar from "../instance-detail/BrowserAddressBar.vue";
import { normalizeDesktopBrowserUrl } from "../instance-detail/browserAddressSuggestions";
import { useBrowserStartPageData } from "../instance-detail/useBrowserStartPageData";
import { useBrowserPreferences } from "../instance-detail/browserPreferences";
import BrowserTabIcon from "../shared/BrowserTabIcon.vue";
import StoryResourceHomeRow from "./StoryResourceHomeRow.vue";

const props = defineProps<{ instanceId: string; favoriteUrls: ReadonlySet<string>; websiteFavoritesFull: boolean }>();
const emit = defineEmits<{ open: [url: string]; toggleFavorite: [url: string, title: string] }>();
const { t } = useI18n();
const { pinned, recent } = useBrowserStartPageData(() => props.instanceId);
const preferences = useBrowserPreferences();
const address = ref("");
const invalidAddress = ref(false);
const historyId = useId();
const RECENT_PREVIEW_LIMIT = 3;
const showAllRecent = ref(false);
const historyList = ref<HTMLUListElement | null>(null);
const historyBounds = ref({ preview: 0, full: 0 });
const historyHeight = computed(() => historyBounds.value.full
  ? `${showAllRecent.value ? historyBounds.value.full : historyBounds.value.preview}px`
  : undefined);

function measureHistory() {
  const list = historyList.value;
  const previewCount = Math.min(recent.value.length, RECENT_PREVIEW_LIMIT);
  const lastPreviewRow = list?.children.item(previewCount - 1);
  if (!list || !lastPreviewRow) return;
  const bounds = list.getBoundingClientRect();
  historyBounds.value = { preview: lastPreviewRow.getBoundingClientRect().bottom - bounds.top, full: bounds.height };
}

watchPostEffect(measureHistory);
useResizeObserver(historyList, measureHistory);

function submitAddress(value: string) {
  let url: string;
  try { url = normalizeDesktopBrowserUrl(value); }
  catch { invalidAddress.value = true; return; }
  emit("open", url);
}
</script>

<style scoped>
.browser-quick-open { display:grid; min-width:0; gap:10px; }
.browser-quick-open-error { margin:0; padding-inline:14px; color:var(--status-danger, #b42318); font-size:12px; }
.browser-quick-open-recent { min-width:0; }
.browser-quick-open-recent-header { display:flex; min-height:28px; align-items:center; justify-content:space-between; gap:8px; }
.browser-quick-open-recent-header h2 { display:flex; align-items:center; gap:6px; margin:0; padding-inline-start:var(--story-resource-row-inset); color:var(--text-muted); font-size:12px; font-weight:500; }
.browser-quick-open-history-toggle { color:var(--text-muted); font-size:12px; font-weight:400; }
.browser-quick-open-history-toggle > svg { transition:transform 180ms ease; }
.browser-quick-open-history-toggle[aria-expanded="true"] > svg { transform:rotate(180deg); }
.browser-quick-open-history-clip { overflow:clip; overflow-clip-margin:2px; transition:max-block-size 180ms ease; }
.browser-quick-open-history { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr)); gap:4px 6px; list-style:none; margin:0; padding:0; }
.browser-quick-open-history > li { transition:opacity 140ms ease; }
.browser-quick-open-history > li[inert] { opacity:0; }
@media (prefers-reduced-motion: reduce) {
  .browser-quick-open-history-clip, .browser-quick-open-history > li, .browser-quick-open-history-toggle > svg { transition:none; }
}
</style>
