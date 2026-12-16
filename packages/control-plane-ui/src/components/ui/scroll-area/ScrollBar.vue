<script setup lang="ts">
import type { ScrollAreaScrollbarProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { reactiveOmit } from "@vueuse/core"
import { ScrollAreaScrollbar, ScrollAreaThumb } from "reka-ui"
import { cn } from "@/lib/utils"

const props = withDefaults(defineProps<ScrollAreaScrollbarProps & { class?: HTMLAttributes["class"] }>(), {
  orientation: "vertical",
})

const delegatedProps = reactiveOmit(props, "class")
</script>

<template>
  <ScrollAreaScrollbar
    v-bind="delegatedProps"
    :class="
      cn('scrollbar-track flex touch-none select-none',
         orientation === 'vertical'
           && 'h-full w-[var(--scrollbar-track-size)] py-px',
         orientation === 'horizontal'
           && 'h-[var(--scrollbar-track-size)] flex-col px-px',
         props.class)"
  >
    <ScrollAreaThumb class="scrollbar-thumb relative flex-1" />
  </ScrollAreaScrollbar>
</template>

<style scoped>
.scrollbar-thumb::after {
  content: "";
  position: absolute;
  inset: 0;
  margin: auto;
  pointer-events: none;
  border-radius: 999px;
  background: var(--scrollbar-thumb);
}

.scrollbar-track[data-orientation="vertical"] .scrollbar-thumb::after {
  width: var(--thumb-size, var(--scrollbar-thumb-size));
}

.scrollbar-track[data-orientation="horizontal"] .scrollbar-thumb::after {
  height: var(--thumb-size, var(--scrollbar-thumb-size));
}

.scrollbar-track:is(:hover, :active) .scrollbar-thumb::after {
  --thumb-size: var(--scrollbar-thumb-hover-size);
  background: var(--scrollbar-thumb-hover);
}

.scrollbar-track[data-state="hidden"] {
  pointer-events: none;
}

@media (prefers-reduced-motion: no-preference) {
  .scrollbar-track[data-state="visible"] {
    animation: scrollbar-fade-in 140ms ease both;
  }

  .scrollbar-track[data-state="hidden"] {
    animation: scrollbar-fade-out 140ms ease both;
  }

  .scrollbar-thumb::after {
    transition: width 140ms ease, height 140ms ease, background-color 140ms ease;
  }
}

@keyframes scrollbar-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes scrollbar-fade-out {
  from { opacity: 1; }
  to { opacity: 0; }
}
</style>
