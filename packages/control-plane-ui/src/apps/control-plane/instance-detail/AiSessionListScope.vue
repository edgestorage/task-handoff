<template>
  <slot />
</template>

<script setup lang="ts">
import { provide } from "vue";
import { aiSessionListKey, type AiSessionListController } from "./aiSessionList";

const props = defineProps<{
  controller: AiSessionListController;
}>();

provide(aiSessionListKey, props.controller);
</script>
