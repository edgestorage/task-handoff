<script setup lang="ts">
import { TooltipContent } from "../ui/tooltip";

defineProps<{ src?: string; alt: string }>();
</script>

<template>
  <TooltipContent class="ai-session-compact-image-tooltip border-0 p-0" side="bottom" :side-offset="8" :collision-padding="12">
    <img v-if="src" :src="src" :alt="alt" />
    <slot v-else />
  </TooltipContent>
</template>

<style scoped>
:global(.ai-session-compact-image-tooltip) { width: min(280px, var(--reka-tooltip-content-available-width)); max-height: min(280px, var(--reka-tooltip-content-available-height)); overflow: hidden; border-radius: 7px; padding: 0; }
.ai-session-compact-image-tooltip img { display: block; width: 100%; max-height: min(270px, var(--reka-tooltip-content-available-height)); border-radius: inherit; object-fit: contain; }
</style>
