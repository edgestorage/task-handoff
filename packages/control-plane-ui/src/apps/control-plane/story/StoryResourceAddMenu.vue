<template>
  <DropdownMenu :open="open" :modal="false" @update:open="setOpen">
    <DropdownMenuTrigger as-child :disabled="disabled">
      <span
        class="story-resource-add-switch"
        :class="{ 'is-expanded': expanded, 'has-leading-tabs': hasLeadingTabs }"
        @contextmenu.prevent="setOpen(true)"
      >
        <TooltipProvider :delay-duration="500">
          <Tooltip :disabled="expanded || open">
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                class="story-resource-header-action story-resource-add-plus"
                :aria-label="label"
                :aria-hidden="expanded || undefined"
                :tabindex="expanded ? -1 : undefined"
                :inert="expanded || undefined"
                @click.capture="openHome"
                @keydown.capture="handleTriggerKey"
                @pointerenter="scheduleOpen"
                @pointerleave="scheduleClose"
              >
                <Plus :size="16" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="6">{{ label }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <span
          class="session-tab-item story-resource-new-tab story-resource-add-tab active"
          role="tab"
          :aria-selected="expanded"
          :aria-label="label"
          :title="label"
          :aria-hidden="!expanded || undefined"
          :tabindex="expanded ? 0 : -1"
          :inert="!expanded || undefined"
          @click.capture="handleExpandedClick"
          @keydown.enter.stop.prevent="setOpen(false)"
          @keydown.space.stop.prevent="setOpen(false)"
        >
          <span class="session-tab-button">
            <Plus :size="14" class="session-tab-icon" aria-hidden="true" />
            <span class="session-tab-text"><strong>{{ label }}</strong></span>
          </span>
          <button type="button" class="session-tab-close" :aria-label="closeLabel" :title="closeLabel" @click.stop="closeHome">
            <X :size="13" />
          </button>
        </span>
      </span>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      class="app-launch-menu"
      align="end"
      :collision-padding="12"
      :side-offset="8"
      @close-auto-focus="restoreHoverFocus"
    >
      <ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll" @pointerenter="clearTimer" @pointerleave="scheduleClose">
        <slot :cancel-hover-close="clearTimer" :schedule-hover-close="scheduleClose" />
      </ScrollArea>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script setup lang="ts">
import { Plus, X } from "@lucide/vue";
import { onBeforeUnmount, ref, watch } from "vue";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";

const props = defineProps<{ disabled: boolean; label: string; closeLabel: string; contextKey?: string; expanded?: boolean; hasLeadingTabs?: boolean }>();
const emit = defineEmits<{ home: []; closeHome: [] }>();
const HOVER_OPEN_DELAY_MS = 1000;
const HOVER_CLOSE_DELAY_MS = 220;
const open = ref(false);
let openedByHover = false;
let focusBeforeHover: HTMLElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function clearTimer() {
  clearTimeout(timer);
  timer = undefined;
}

function setOpen(value: boolean) {
  clearTimer();
  if (value) openedByHover = false;
  open.value = value && !props.disabled;
}

function scheduleOpen(event: PointerEvent) {
  if (event.pointerType !== "mouse" || props.disabled) return;
  clearTimer();
  if (open.value) return;
  timer = setTimeout(() => {
    openedByHover = true;
    focusBeforeHover = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    open.value = true;
    timer = undefined;
  }, HOVER_OPEN_DELAY_MS);
}

function scheduleClose(event: PointerEvent) {
  if (event.pointerType !== "mouse") return;
  clearTimer();
  if (open.value && openedByHover) timer = setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS);
}

function openHome(event: MouseEvent) {
  if (event.button !== 0 || event.ctrlKey) return;
  event.stopImmediatePropagation();
  setOpen(false);
  if (!props.disabled) emit("home");
}

function handleExpandedClick(event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : undefined;
  if (target?.closest(".session-tab-close")) return;
  event.stopImmediatePropagation();
  setOpen(false);
}

function closeHome() {
  setOpen(false);
  emit("closeHome");
}

function handleTriggerKey(event: KeyboardEvent) {
  if (event.key === "Enter" || event.key === " ") event.stopImmediatePropagation();
}

function restoreHoverFocus(event: Event) {
  if (!openedByHover) return;
  event.preventDefault();
  const active = document.activeElement;
  if (active === document.body || !(active instanceof HTMLElement) || (event.target instanceof HTMLElement && event.target.contains(active))) {
    focusBeforeHover?.focus({ preventScroll: true });
  }
  focusBeforeHover = undefined;
}

watch(() => [props.disabled, props.contextKey, props.expanded], () => setOpen(false));
onBeforeUnmount(clearTimer);
</script>

<style scoped>
.story-resource-add-switch { position:relative; display:inline-flex; width:28px; height:30px; flex:0 0 auto; align-self:center; margin-left:4px; overflow:hidden; transition:width 180ms cubic-bezier(.2,.8,.2,1), margin-left 180ms cubic-bezier(.2,.8,.2,1); }
.story-resource-add-switch.is-expanded { width:132px; margin-left:0; }
.story-resource-add-switch.is-expanded.has-leading-tabs { margin-left:4px; }
.story-resource-header-action { position:absolute; inset-block:1px; inset-inline-start:0; width:28px; min-width:28px; height:28px; flex:0 0 28px; margin:0; border:0; border-radius:7px; background:transparent; color:var(--text-muted); padding:0; transition:opacity 120ms ease, transform 180ms cubic-bezier(.2,.8,.2,1); }
.story-resource-header-action:hover, .story-resource-header-action:focus-visible, .story-resource-add-switch[data-state="open"] .story-resource-header-action { background:color-mix(in srgb,var(--surface-raised) 92%,var(--white) 4%); color:var(--text-strong); }
.story-resource-add-tab { position:absolute; inset-block:0; inset-inline-start:0; box-sizing:border-box; width:0; min-width:0; max-width:none; opacity:0; transform:translateX(-4px) scaleX(.94); pointer-events:none; transition:width 180ms cubic-bezier(.2,.8,.2,1), opacity 120ms ease, transform 180ms cubic-bezier(.2,.8,.2,1); }
.story-resource-new-tab .session-tab-button { min-width:0; }
.story-resource-new-tab .session-tab-text { flex:1 1 auto; }
.story-resource-add-switch.is-expanded .story-resource-add-plus { opacity:0; transform:translateX(4px) scale(.9); pointer-events:none; }
.story-resource-add-switch.is-expanded .story-resource-add-tab { width:132px; opacity:1; transform:none; pointer-events:auto; }
@media (prefers-reduced-motion: reduce) { .story-resource-add-switch, .story-resource-add-plus, .story-resource-add-tab { transition:none; } }
</style>
