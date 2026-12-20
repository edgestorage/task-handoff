<template>
  <Teleport :to="target">
    <Transition name="floating-panel-slot">
      <span v-if="minimized" ref="slot" class="floating-panel-slot" :class="{ 'has-label': labelVisible }">
        <span ref="anchor" class="floating-panel-anchor">
          <TooltipProvider :delay-duration="160">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button type="button" variant="ghost" size="icon" class="control-plane-icon-button floating-panel-restore" :class="{ 'has-label': labelVisible }" :style="labelVisible ? restoreLabelStyle : undefined" :aria-label="label" @click="emit('restore')">
                  <PanelBottom :size="16" aria-hidden="true" />
                  <span v-if="labelVisible" class="floating-panel-label">{{ title }}</span>
                  <span v-if="busy" class="floating-panel-busy" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" :side-offset="8" class="floating-panel-tooltip">{{ label }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <span ref="labelProbe" class="floating-panel-label floating-panel-label-probe" aria-hidden="true">{{ title }}</span>
        </span>
      </span>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { PanelBottom } from "@lucide/vue";
import { Button } from "../../components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../components/ui/tooltip";
import { floatingPanelFrames } from "./floatingPanelMotion";
import { floatingPanelLabelFits } from "./floatingPanelLabel";

const props = defineProps<{ target: string; panel?: HTMLElement; minimized: boolean; label: string; title?: string; busy?: boolean }>();
const emit = defineEmits<{ restore: []; restored: [] }>();
const anchor = ref<HTMLElement>();
const slot = ref<HTMLElement>();
const labelProbe = ref<HTMLElement>();
const labelVisible = ref(false);
const flightDuration = 360;
const restoreLabelStyle = { width: "auto", flex: "0 0 auto", padding: "0 10px 0 8px" };
let labelObserver: ResizeObserver | undefined;
let labelMutationObserver: MutationObserver | undefined;
let measureFrame = 0;

function visibleWidth(element: Element) {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 ? rect.width : 0;
}

function titlebarTabContentWidth(tabs: HTMLElement) {
  let width = 0;
  for (const element of tabs.querySelectorAll<HTMLElement>(".session-tab-strip-content")) {
    width += element.scrollWidth;
  }
  for (const element of tabs.querySelectorAll<HTMLElement>(".session-ai-home, .session-preview-tools, .story-resource-add-switch")) {
    width += visibleWidth(element);
  }
  return width;
}

function tabStrip() {
  return anchor.value?.closest<HTMLElement>(".session-preview-toolbar")
    ?? anchor.value?.closest(".simple-window-titlebar")?.querySelector<HTMLElement>("#instance-detail-titlebar-tabs");
}

function measureLabel() {
  measureFrame = 0;
  const anchorElement = anchor.value;
  const probe = labelProbe.value;
  if (!props.minimized || !anchorElement || !probe) {
    labelVisible.value = false;
    return;
  }
  const tabs = tabStrip();
  if (!tabs || tabs.classList.contains("split")) {
    labelVisible.value = false;
    return;
  }
  labelVisible.value = floatingPanelLabelFits({
    labelWidth: probe.getBoundingClientRect().width,
    tabsWidth: tabs.getBoundingClientRect().width,
    tabContentWidth: titlebarTabContentWidth(tabs),
    labelShown: labelVisible.value,
  });
}

function scheduleLabelMeasure() {
  if (!props.minimized) return;
  cancelAnimationFrame(measureFrame);
  measureFrame = requestAnimationFrame(measureLabel);
}

function observeLabelSpace() {
  labelObserver?.disconnect();
  labelMutationObserver?.disconnect();
  labelObserver = undefined;
  labelMutationObserver = undefined;
  const tabs = tabStrip();
  if (!tabs || typeof ResizeObserver === "undefined") return;
  labelObserver = new ResizeObserver(scheduleLabelMeasure);
  labelObserver.observe(tabs);
  const actions = anchor.value?.closest<HTMLElement>(".simple-window-titlebar-actions");
  if (actions) labelObserver.observe(actions);
  if (typeof MutationObserver !== "undefined") {
    labelMutationObserver = new MutationObserver(scheduleLabelMeasure);
    labelMutationObserver.observe(tabs, {
      childList: true, subtree: true, characterData: true,
      ...(tabs.matches(".session-preview-toolbar") ? { attributeFilter: ["class"] } : {}),
    });
  }
}

watch([() => props.minimized, () => props.title], async ([minimized]) => {
  cancelAnimationFrame(measureFrame);
  if (!minimized) {
    labelVisible.value = false;
    labelObserver?.disconnect();
    labelMutationObserver?.disconnect();
    labelObserver = undefined;
    labelMutationObserver = undefined;
    return;
  }
  await nextTick();
  observeLabelSpace();
  scheduleLabelMeasure();
}, { immediate: true });

onBeforeUnmount(() => {
  cancelAnimationFrame(measureFrame);
  labelObserver?.disconnect();
  labelMutationObserver?.disconnect();
});

watch(() => props.minimized, async (minimized, _, onCleanup) => {
  const previous = anchor.value?.getBoundingClientRect();
  const keyboard = document.activeElement?.matches(":focus-visible");
  const motions: Animation[] = [];
  let shell: HTMLElement | undefined;
  let cancelled = false;
  onCleanup(() => {
    cancelled = true;
    motions.forEach((motion) => motion.cancel());
    shell?.remove();
  });
  await nextTick();
  const panel = props.panel;
  if (cancelled || !panel?.isConnected) return;
  const target = minimized ? anchor.value?.getBoundingClientRect() : previous;
  const button = anchor.value?.querySelector("button");
  if (minimized && keyboard) {
    button?.focus({ preventScroll: true });
  }
  const bounds = panel.getBoundingClientRect();
  if (panel.animate && bounds.width && bounds.height && target?.width && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const style = getComputedStyle(panel);
    shell = document.createElement("div");
    shell.className = "floating-panel-flight";
    shell.setAttribute("aria-hidden", "true");
    Object.assign(shell.style, {
      position: "fixed", top: "0", left: "0", zIndex: "100", pointerEvents: "none", boxSizing: "border-box",
      background: style.backgroundColor, border: style.border, boxShadow: style.boxShadow, backdropFilter: style.backdropFilter,
    });
    document.body.append(shell);
    const frames = floatingPanelFrames(bounds, target, style.transform);
    const timing: KeyframeAnimationOptions = {
      duration: flightDuration, direction: minimized ? "normal" : "reverse",
      easing: minimized ? "linear" : "cubic-bezier(0.54, 0, 0.72, 0.68)",
    };
    const flight = shell.animate(frames.map((frame) => frame.shell), timing);
    motions.push(flight, panel.animate(frames.map((frame) => frame.panel), timing));
    if (minimized && button) motions.push(button.animate([
      { transform: "scale(0.78)", opacity: 0, easing: "ease-out" },
      { transform: "scale(1)", opacity: 1, offset: 0.5, easing: "ease-in" },
      { transform: "scale(1.05)", opacity: 1, offset: 0.75, easing: "ease-out" },
      { transform: "scale(1)", opacity: 1 },
    ], { delay: 45, duration: flightDuration + 60, fill: "backwards" }));
    await flight.finished.catch(() => undefined);
    shell.remove();
  }
  if (!cancelled && !minimized && document.activeElement === document.body) emit("restored");
});
</script>

<style scoped>
.floating-panel-slot {
  display: flex;
  flex: none;
  justify-content: flex-end;
  width: 30px;
}
.floating-panel-slot.has-label { width: auto; }
.floating-panel-anchor { position: relative; display: flex; flex: none; }
.floating-panel-slot .floating-panel-anchor .floating-panel-restore.has-label {
  width: auto;
  max-width: 230px;
  flex: 0 0 auto;
  gap: 6px;
  padding: 0 10px 0 8px;
}
.floating-panel-label {
  min-width: 0;
  max-width: 180px;
  overflow: hidden;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.floating-panel-label-probe {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
}
.floating-panel-busy {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--status-success);
  box-shadow: 0 0 0 1px var(--surface);
}
.floating-panel-tooltip { max-width: min(320px, var(--reka-tooltip-content-available-width)); overflow-wrap: anywhere; }
</style>
