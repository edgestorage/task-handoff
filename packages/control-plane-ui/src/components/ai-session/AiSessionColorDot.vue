<template>
  <span class="session-color-dot" :data-color="color" aria-hidden="true" />
</template>

<script setup lang="ts">
import type { AiSessionTagColor } from "@task-handoff/protocol/ai-sessions";

defineProps<{ color: AiSessionTagColor }>();
</script>

<style scoped>
.session-color-dot {
  display: inline-block;
  flex: none;
  width: var(--session-color-dot-size, 10px);
  height: var(--session-color-dot-size, 10px);
  border: 1px solid #fff;
  border-radius: 50%;
  background: var(--session-tag-color);
}
.session-color-dot[data-color="red"] { --session-tag-color: #ef6263; }
.session-color-dot[data-color="orange"] { --session-tag-color: #f49748; }
.session-color-dot[data-color="yellow"] { --session-tag-color: #e5bd42; }
.session-color-dot[data-color="green"] { --session-tag-color: #53b876; }
.session-color-dot[data-color="blue"] { --session-tag-color: #5799ee; }
.session-color-dot[data-color="purple"] { --session-tag-color: #a681dc; }
.session-color-dot[data-color="gray"] { --session-tag-color: #90949f; }
</style>
