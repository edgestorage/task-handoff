<template>
  <Teleport to="#workbench-floating-panel-actions">
    <Transition name="floating-panel-slot">
      <span v-if="minimized" class="floating-panel-slot">
        <span ref="anchor" class="floating-panel-anchor">
          <TooltipProvider :delay-duration="160">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button type="button" variant="ghost" size="icon" class="control-plane-icon-button floating-panel-restore" :aria-label="label" @click="emit('restore')">
                  <PanelBottom :size="16" aria-hidden="true" />
                  <span v-if="busy" class="floating-panel-busy" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" :side-offset="8" class="floating-panel-tooltip">{{ label }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </span>
      </span>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { PanelBottom } from "@lucide/vue";
import { Button } from "../../components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../components/ui/tooltip";
import { floatingPanelFrames } from "./floatingPanelMotion";

const props = defineProps<{ panel?: HTMLElement; minimized: boolean; label: string; busy?: boolean }>();
const emit = defineEmits<{ restore: []; restored: [] }>();
const anchor = ref<HTMLElement>();
const flightDuration = 360;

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
.floating-panel-anchor { display: flex; flex: none; }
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
