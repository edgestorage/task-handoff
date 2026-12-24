<template>
  <Monitor v-if="runtimeType === 'local'" :size="14" aria-hidden="true" />
  <Container v-else-if="runtimeType === 'docker'" :size="14" aria-hidden="true" />
  <ShipWheel v-else-if="runtimeType === 'kubernetes'" :size="14" aria-hidden="true" />
  <Terminal v-else-if="runtimeType === 'wsl'" :size="14" aria-hidden="true" />
  <Boxes v-else :size="14" aria-hidden="true" />
</template>

<script setup lang="ts">
import { Boxes, Container, Monitor, ShipWheel, Terminal } from "@lucide/vue";

defineProps<{ runtimeType?: string }>();
</script>
