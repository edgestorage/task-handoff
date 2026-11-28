<script lang="ts" setup>
import type { ToasterProps } from "vue-sonner"
import { reactiveOmit, useMutationObserver } from "@vueuse/core"
import { CircleAlertIcon, CircleCheckIcon, InfoIcon, Loader2Icon, TriangleAlertIcon, XIcon } from "@lucide/vue"
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue"
import { Toaster as Sonner } from "vue-sonner"
import { visibleToastBounds } from "./toastRegion"
import "vue-sonner/style.css"

const props = defineProps<ToasterProps>()
const delegatedProps = reactiveOmit(props, "toastOptions")
const resolvedTheme = ref<"light" | "dark">("light")

function syncTheme() {
  resolvedTheme.value = document.documentElement.classList.contains("dark") ? "dark" : "light"
}

syncTheme()
useMutationObserver(document.documentElement, syncTheme, { attributes: true, attributeFilter: ["class", "data-theme"] })

let mutations: MutationObserver | undefined
let sizes: ResizeObserver | undefined
let frame = 0

function measureToasts() {
  frame = 0
  visibleToastBounds.value = [...document.querySelectorAll<HTMLElement>('.toaster[data-sonner-toaster] [data-sonner-toast]')]
    .map((toast) => toast.getBoundingClientRect())
    .filter((bounds) => bounds.height > 0)
    .map(({ top, bottom, left, right, height }) => ({ top, bottom, left, right, height }))
}

function scheduleMeasure() {
  if (!frame) frame = requestAnimationFrame(measureToasts)
}

onMounted(async () => {
  await nextTick()
  const toaster = document.querySelector('.toaster[data-sonner-toaster]')
  if (!toaster) return
  sizes = new ResizeObserver(scheduleMeasure)
  const observeToasts = () => {
    sizes?.disconnect()
    sizes?.observe(toaster)
    toaster.querySelectorAll('[data-sonner-toast]').forEach((toast) => sizes?.observe(toast))
    scheduleMeasure()
  }
  mutations = new MutationObserver(observeToasts)
  mutations.observe(toaster, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-visible', 'data-state'] })
  window.addEventListener('resize', scheduleMeasure)
  observeToasts()
})

onBeforeUnmount(() => {
  mutations?.disconnect()
  sizes?.disconnect()
  window.removeEventListener('resize', scheduleMeasure)
  if (frame) cancelAnimationFrame(frame)
  visibleToastBounds.value = []
})
</script>

<template>
  <div class="task-handoff-toast-layer" @pointerdown.stop @focusin.stop>
    <Sonner
      class="toaster group"
      :toast-options="{
        unstyled: true,
        classes: {
          toast: 'task-handoff-toast',
          title: 'task-handoff-toast-title',
          description: 'task-handoff-toast-description',
          icon: 'task-handoff-toast-icon',
          closeButton: 'task-handoff-toast-close',
          actionButton: 'task-handoff-toast-action',
          cancelButton: 'task-handoff-toast-cancel',
          success: 'is-success',
          error: 'is-error',
          warning: 'is-warning',
          info: 'is-info',
        },
      }"
      v-bind="delegatedProps"
      :theme="props.theme ?? resolvedTheme"
      :style="{ '--width': '328px', ...props.style }"
    >
      <template #success-icon>
        <CircleCheckIcon class="size-4" />
      </template>
      <template #info-icon>
        <InfoIcon class="size-4" />
      </template>
      <template #warning-icon>
        <TriangleAlertIcon class="size-4" />
      </template>
      <template #error-icon>
        <CircleAlertIcon class="size-4" />
      </template>
      <template #loading-icon>
        <div>
          <Loader2Icon class="size-4 animate-spin" />
        </div>
      </template>
      <template #close-icon>
        <XIcon class="size-3.5" />
      </template>
    </Sonner>
  </div>
</template>

<style>
.task-handoff-toast-layer {
  pointer-events: none;
}

.toaster[data-sonner-toaster][data-y-position="top"] {
  top: 68px;
}

.toaster[data-sonner-toaster][data-x-position="right"] {
  right: 18px;
}

.task-handoff-toast[data-sonner-toast] {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items: start;
  gap: 5px 9px;
  width: 100%;
  min-height: 44px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-overlay);
  color: var(--text-strong);
  box-shadow: var(--shadow-soft);
  font-size: 13px;
  font-weight: 400;
  line-height: 1.45;
  padding: 9px 9px 9px 11px;
}

.task-handoff-toast[data-sonner-toast][data-visible="true"] {
  pointer-events: auto;
}

.task-handoff-toast-icon {
  display: grid;
  min-height: 24px;
  place-items: center;
  color: var(--text-muted);
}

.task-handoff-toast [data-content] {
  display: grid;
  grid-column: 2;
  min-width: 0;
  min-height: 24px;
  align-content: center;
}

.task-handoff-toast.is-success .task-handoff-toast-icon { color: var(--status-success); }
.task-handoff-toast.is-error .task-handoff-toast-icon { color: var(--status-danger); }
.task-handoff-toast.is-warning .task-handoff-toast-icon { color: var(--status-warning); }
.task-handoff-toast.is-info .task-handoff-toast-icon { color: var(--status-info); }
.task-handoff-toast-title { color: var(--text-strong); }
.task-handoff-toast[data-sonner-toast] .task-handoff-toast-description { color: var(--text-muted); }

.task-handoff-toast-close {
  display: grid;
  grid-column: 3;
  grid-row: 1;
  width: 24px;
  height: 24px;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  padding: 0;
}

.task-handoff-toast-action,
.task-handoff-toast-cancel {
  grid-column: 2;
  justify-self: start;
  min-height: 26px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface-raised);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 3px 8px;
}

.task-handoff-toast-close:hover,
.task-handoff-toast-action:hover,
.task-handoff-toast-cancel:hover {
  background: var(--surface-hover);
  color: var(--text-strong);
}
</style>
