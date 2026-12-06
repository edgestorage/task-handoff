<template>
  <div ref="stageEl" class="ai-session-prompt-transition">
    <div ref="contentEl" class="ai-session-prompt-transition-content">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";

const props = defineProps<{
  promptKey: string;
}>();

const emit = defineEmits<{
  transitioningChange: [transitioning: boolean];
}>();

const HEIGHT_DURATION_MS = 200;
const OPACITY_DURATION_MS = 170;
const HEIGHT_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const HEIGHT_ANIMATION_THRESHOLD_PX = 0.5;

const stageEl = ref<HTMLElement>();
const contentEl = ref<HTMLElement>();
let heightAnimation: Animation | undefined;
let contentAnimation: Animation | undefined;
let ghostAnimation: Animation | undefined;
let ghostEl: HTMLElement | undefined;
let runId = 0;
let transitioning = false;
let lastPromptKey = props.promptKey;

function prefersReducedMotion() {
  return typeof window !== "undefined"
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function opacityOf(element: HTMLElement) {
  const opacity = Number.parseFloat(window.getComputedStyle(element).opacity);
  return Number.isFinite(opacity) ? opacity : 1;
}

function stageChromeHeight(stage: HTMLElement) {
  const style = window.getComputedStyle(stage);
  const sum = (first: string, second: string) => (Number.parseFloat(first) || 0) + (Number.parseFloat(second) || 0);
  return sum(style.paddingTop, style.paddingBottom) + sum(style.borderTopWidth, style.borderBottomWidth);
}

function targetHeight() {
  const stage = stageEl.value;
  const content = contentEl.value;
  if (!stage || !content) return 0;
  return Math.max(0, content.getBoundingClientRect().height + stageChromeHeight(stage));
}

function cancelAnimations() {
  heightAnimation?.cancel();
  contentAnimation?.cancel();
  ghostAnimation?.cancel();
  heightAnimation = undefined;
  contentAnimation = undefined;
  ghostAnimation = undefined;
}

function removeGhost() {
  ghostEl?.remove();
  ghostEl = undefined;
}

function resetStyles() {
  const stage = stageEl.value;
  if (stage) {
    stage.style.removeProperty("height");
    stage.style.removeProperty("overflow");
    stage.style.removeProperty("will-change");
    stage.style.removeProperty("box-sizing");
  }
  const content = contentEl.value;
  if (content) {
    content.style.removeProperty("opacity");
    content.style.removeProperty("will-change");
  }
}

function finishTransition() {
  runId += 1;
  cancelAnimations();
  removeGhost();
  resetStyles();
  if (!transitioning) return;
  transitioning = false;
  emit("transitioningChange", false);
}

function cloneContentForGhost() {
  const content = contentEl.value;
  if (!content?.firstElementChild) return undefined;
  const clone = content.cloneNode(true) as HTMLElement;
  for (const element of clone.querySelectorAll("[id]")) element.removeAttribute("id");
  clone.classList.add("ai-session-prompt-transition-ghost");
  clone.setAttribute("aria-hidden", "true");
  clone.inert = true;
  return clone;
}

function startTransition(currentRun: number, fromHeight: number, fromOpacity: number, ghost: HTMLElement | undefined) {
  if (currentRun !== runId) return;
  const stage = stageEl.value;
  const content = contentEl.value;
  if (!stage || !content || typeof stage.animate !== "function") {
    finishTransition();
    return;
  }
  const toHeight = targetHeight();
  if (ghost) {
    stage.appendChild(ghost);
    ghostEl = ghost;
  }
  if (Math.abs(toHeight - fromHeight) >= HEIGHT_ANIMATION_THRESHOLD_PX) {
    heightAnimation = stage.animate(
      [{ height: `${Math.max(0, fromHeight)}px` }, { height: `${toHeight}px` }],
      { duration: HEIGHT_DURATION_MS, easing: HEIGHT_EASING, fill: "both" },
    );
  } else {
    // Keep the exact fractional target while the crossfade runs. Animating a
    // sub-pixel difference only makes the content below shimmer and then snap
    // back when inline height is cleared.
    stage.style.height = `${toHeight}px`;
  }
  contentAnimation = content.animate(
    [{ opacity: 0 }, { opacity: 1 }],
    { duration: OPACITY_DURATION_MS, easing: "ease", fill: "both" },
  );
  if (ghostEl) {
    ghostAnimation = ghostEl.animate(
      [{ opacity: fromOpacity }, { opacity: 0 }],
      { duration: OPACITY_DURATION_MS, easing: "ease", fill: "both" },
    );
  }
  const animations = [heightAnimation, contentAnimation, ghostAnimation].filter((animation): animation is Animation => Boolean(animation));
  void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
    if (currentRun !== runId) return;
    finishTransition();
  });
}

function prepareTransition(key: string) {
  if (key === lastPromptKey) return;
  lastPromptKey = key;
  const stage = stageEl.value;
  const content = contentEl.value;
  if (!stage || !content || prefersReducedMotion() || typeof stage.animate !== "function") {
    finishTransition();
    return;
  }
  // flush: pre guarantees this runs before Vue patches the incoming slot. Lock
  // the rendered height first so the conversation below never sees the new
  // prompt's height for a single frame, including when a transition is already
  // in flight.
  const fromHeight = stage.getBoundingClientRect().height;
  const fromOpacity = opacityOf(content);
  const ghost = cloneContentForGhost();
  cancelAnimations();
  removeGhost();
  stage.style.boxSizing = "border-box";
  stage.style.height = `${Math.max(0, fromHeight)}px`;
  stage.style.overflow = "hidden";
  stage.style.willChange = "height";
  content.style.opacity = "0";
  content.style.willChange = "opacity";
  if (!transitioning) {
    transitioning = true;
    emit("transitioningChange", true);
  }
  const currentRun = ++runId;
  void nextTick(() => startTransition(currentRun, fromHeight, fromOpacity, ghost));
}

watch(() => props.promptKey, prepareTransition, { flush: "pre" });

onBeforeUnmount(finishTransition);
</script>

<style scoped>
.ai-session-prompt-transition {
  position: relative;
  display: grid;
  min-width: 0;
  overflow-anchor: none;
}

.ai-session-prompt-transition-content {
  display: grid;
  grid-area: 1 / 1;
  align-self: start;
  min-width: 0;
  overflow-anchor: none;
}

.ai-session-prompt-transition-ghost {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  width: 100%;
  pointer-events: none;
  overflow-anchor: none;
}

@media (prefers-reduced-motion: reduce) {
  .ai-session-prompt-transition-content {
    opacity: 1 !important;
  }
}
</style>
