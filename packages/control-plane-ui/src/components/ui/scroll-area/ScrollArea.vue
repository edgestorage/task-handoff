<script setup lang="ts">
import type { ScrollAreaRootProps } from "reka-ui"
import { useTemplateRef, watchPostEffect, type HTMLAttributes } from "vue"
import { reactiveOmit } from "@vueuse/core"
import {
  ScrollAreaCorner,
  ScrollAreaRoot,
  ScrollAreaViewport,
} from "reka-ui"
import { cn } from "@/lib/utils"
import ScrollBar from "./ScrollBar.vue"

const props = withDefaults(defineProps<ScrollAreaRootProps & {
  class?: HTMLAttributes["class"]
  horizontal?: boolean
  fadeTop?: boolean
  fadeBottom?: boolean
}>(), {
  horizontal: true,
})

const delegatedProps = reactiveOmit(props, "class", "horizontal", "fadeTop", "fadeBottom")
const scrollViewport = useTemplateRef<InstanceType<typeof ScrollAreaViewport>>("scrollViewport")

function fadeSize(distance: number) {
  return distance <= 1 ? "0px" : `${Math.min(18, distance)}px`
}

watchPostEffect((onCleanup) => {
  const { fadeTop, fadeBottom } = props
  if (!fadeTop && !fadeBottom) return
  const viewport = scrollViewport.value?.viewportElement
  if (!viewport) return

  const updateFade = () => {
    const top = viewport.scrollTop
    const bottom = viewport.scrollHeight - viewport.clientHeight - top
    viewport.style.setProperty("--scroll-fade-top", fadeSize(fadeTop ? top : 0))
    viewport.style.setProperty("--scroll-fade-bottom", fadeSize(fadeBottom ? bottom : 0))
  }

  updateFade()
  viewport.addEventListener("scroll", updateFade, { passive: true })
  const observer = new ResizeObserver(updateFade)
  observer.observe(viewport)
  if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
  onCleanup(() => {
    viewport.removeEventListener("scroll", updateFade)
    observer.disconnect()
  })
})
</script>

<template>
  <ScrollAreaRoot v-bind="delegatedProps" :class="cn('relative', fadeTop || fadeBottom ? 'scroll-area-fade' : 'overflow-hidden', props.class)">
    <ScrollAreaViewport ref="scrollViewport" data-task-handoff-scroll-viewport class="h-full w-full rounded-[inherit]">
      <slot />
    </ScrollAreaViewport>
    <ScrollBar />
    <ScrollBar v-if="horizontal" orientation="horizontal" />
    <ScrollAreaCorner />
  </ScrollAreaRoot>
</template>

<style scoped>
.scroll-area-fade > :deep([data-task-handoff-scroll-viewport]) {
  mask-image: linear-gradient(
    to bottom,
    transparent min(2px, var(--scroll-fade-top, 0px)),
    black var(--scroll-fade-top, 0px),
    black calc(100% - var(--scroll-fade-bottom, 0px)),
    transparent calc(100% - min(2px, var(--scroll-fade-bottom, 0px)))
  );
  mask-repeat: no-repeat;
}
</style>
