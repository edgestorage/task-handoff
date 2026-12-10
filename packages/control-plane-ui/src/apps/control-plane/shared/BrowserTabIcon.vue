<template>
  <span class="browser-tab-icon" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true">
    <img
      v-if="faviconUrl && !failed"
      class="browser-tab-icon-image"
      :src="faviconUrl"
      :width="size"
      :height="size"
      alt=""
      draggable="false"
      referrerpolicy="no-referrer"
      @error="failed = true"
    />
    <Globe2 v-else :size="size" />
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Globe2 } from "@lucide/vue";
import { normalizeBrowserFaviconUrl } from "./browserFavicon.ts";

const props = withDefaults(defineProps<{ src?: string; size?: number }>(), { size: 14 });
const failed = ref(false);
const faviconUrl = computed(() => normalizeBrowserFaviconUrl(props.src));

watch(faviconUrl, () => {
  failed.value = false;
});
</script>

<style scoped>
.browser-tab-icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
}

.browser-tab-icon-image {
  display: block;
  border-radius: 2px;
  object-fit: contain;
}
</style>
