<template>
  <button
    ref="portrait"
    type="button"
    class="th-assistant-portrait"
    :aria-label="t('stories.assistant.interact')"
    :title="t('stories.assistant.interact')"
    @click="interact"
  >
    <canvas ref="canvasEl" class="th-assistant-portrait-canvas" aria-hidden="true" />
  </button>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useEventListener, useMediaQuery, useRafFn, useResizeObserver } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import {
  assistantPortraitActiveAction,
  assistantPortraitScene,
  pickAssistantPortraitAction,
  type AssistantPortraitActionId,
  type AssistantPortraitActiveAction,
  type AssistantPortraitDirection,
  type AssistantPortraitReducedCue,
} from "@task-handoff/assistant-portrait";

type QueuedAssistantPortraitAction = {
  id: AssistantPortraitActionId;
  direction: AssistantPortraitDirection;
};

const { t } = useI18n();
const portrait = ref<HTMLButtonElement>();
const canvasEl = ref<HTMLCanvasElement>();
const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
const target = { x: 0, y: 0 };
const current = { x: 0, y: 0 };
let entranceStarted: number | undefined;
let nextBlink = 0;
let blinkStarted = -1;
let lastFrame = 0;
let blinkScale = 1;
let dirty = true;
let sized = false;
let activeAction: AssistantPortraitActiveAction | undefined;
let queuedAction: QueuedAssistantPortraitAction | undefined;
let lastActionId: AssistantPortraitActionId | undefined;
let reducedCue: AssistantPortraitReducedCue | undefined;
let reducedCueTimer: ReturnType<typeof setTimeout> | undefined;

function axis(distance: number, size: number) { return Math.max(-1, Math.min(1, distance / (size * 1.2))); }
function setTarget(event: PointerEvent) {
  if (!portrait.value || reduced.value || event.pointerType === "touch") return;
  const bounds = portrait.value.getBoundingClientRect();
  target.x = axis(event.clientX - bounds.left - bounds.width / 2, bounds.width);
  target.y = axis(event.clientY - bounds.top - bounds.height / 2, bounds.height);
}
function reset() { target.x = 0; target.y = 0; }

function beginAction(id: AssistantPortraitActionId, direction: AssistantPortraitDirection, startedAt: number) {
  activeAction = assistantPortraitActiveAction(id, direction, startedAt);
  lastActionId = id;
  dirty = true;
}

function finishExpiredAction(now: number) {
  if (!activeAction || now - activeAction.startedAt < activeAction.duration) return;
  const next = queuedAction;
  queuedAction = undefined;
  activeAction = undefined;
  if (next) beginAction(next.id, next.direction, now);
}

function playReducedMotionCue() {
  const id = pickAssistantPortraitAction(Math.random, lastActionId);
  lastActionId = id;
  reducedCue = id === "blush" ? "blush" : "blink";
  if (reducedCueTimer) clearTimeout(reducedCueTimer);
  reducedCueTimer = setTimeout(() => {
    reducedCue = undefined;
    reducedCueTimer = undefined;
    dirty = true;
  }, reducedCue === "blush" ? 700 : 220);
  dirty = true;
}

function clickDirection(event?: MouseEvent): AssistantPortraitDirection {
  const bounds = portrait.value?.getBoundingClientRect();
  if (!bounds || !event || event.detail === 0) return Math.random() < .5 ? -1 : 1;
  return event.clientX < bounds.left + bounds.width / 2 ? -1 : 1;
}

function interact(event?: MouseEvent) {
  if (reduced.value) {
    playReducedMotionCue();
    return;
  }
  const direction = clickDirection(event);
  const id = pickAssistantPortraitAction(Math.random, activeAction?.id ?? lastActionId);
  if (activeAction) {
    queuedAction = { id, direction };
    return;
  }
  beginAction(id, direction, performance.now());
}

function roundRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.fill();
}

function resizeCanvas() {
  const canvas = canvasEl.value;
  if (!canvas) return;
  const bounds = canvas.getBoundingClientRect();
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(bounds.width * ratio));
  const height = Math.max(1, Math.round(bounds.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  sized = true;
  dirty = true;
}

function draw(now: number) {
  const canvas = canvasEl.value;
  const context = canvas?.getContext("2d");
  if (!canvas || !context || !sized) return;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const width = canvas.width / ratio;
  const height = canvas.height / ratio;
  entranceStarted ??= now;
  const scene = assistantPortraitScene({
    width,
    height,
    now,
    entranceStarted,
    currentX: current.x,
    currentY: current.y,
    blinkScale,
    activeAction,
    reducedCue,
    reduceMotion: reduced.value,
  });
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  context.globalAlpha = scene.shadow.opacity;
  context.fillStyle = scene.shadowColor;
  context.beginPath();
  context.ellipse(scene.shadow.cx, scene.shadow.cy, scene.shadow.rx, scene.shadow.ry, 0, 0, Math.PI * 2);
  context.fill();

  context.globalAlpha = scene.bodyOpacity;
  context.fillStyle = scene.wallColor;
  context.strokeStyle = scene.wallColor;
  context.lineWidth = scene.wallStrokeWidth;
  for (const wall of scene.walls) {
    context.beginPath();
    context.moveTo(wall[0].x, wall[0].y);
    for (const point of wall.slice(1)) context.lineTo(point.x, point.y);
    context.closePath();
    context.fill();
    context.stroke();
  }
  context.fillStyle = scene.bodyColor;
  context.beginPath();
  context.moveTo(scene.face[0].x, scene.face[0].y);
  for (const point of scene.face.slice(1)) context.lineTo(point.x, point.y);
  context.closePath();
  context.fill();

  const [a, b, c, d, e, f] = scene.faceMatrix;
  context.setTransform(ratio * a, ratio * b, ratio * c, ratio * d, ratio * e, ratio * f);
  context.fillStyle = scene.detailBar.color;
  roundRect(context, scene.detailBar.x, scene.detailBar.y, scene.detailBar.width, scene.detailBar.height, scene.detailBar.radius);

  context.fillStyle = scene.cheeks.rect.color;
  for (const center of scene.cheeks.centers) {
    context.save();
    context.translate(center, -2.7);
    context.scale(scene.cheeks.scale, scene.cheeks.scale);
    roundRect(context, scene.cheeks.rect.x, scene.cheeks.rect.y, scene.cheeks.rect.width, scene.cheeks.rect.height, scene.cheeks.rect.radius);
    context.restore();
  }

  context.fillStyle = scene.eyes.rect.color;
  for (const center of scene.eyes.centers) {
    context.save();
    context.translate(center + scene.eyes.shiftX, 3.5 + scene.eyes.shiftY);
    context.scale(1, scene.eyes.scaleY);
    roundRect(context, scene.eyes.rect.x, scene.eyes.rect.y, scene.eyes.rect.width, scene.eyes.rect.height, scene.eyes.rect.radius);
    context.fillStyle = scene.eyes.highlight.color;
    roundRect(context, scene.eyes.highlight.x, scene.eyes.highlight.y, scene.eyes.highlight.width, scene.eyes.highlight.height, scene.eyes.highlight.radius);
    context.fillStyle = scene.eyes.rect.color;
    context.restore();
  }

  context.save();
  context.translate(0, -4.1);
  context.scale(1, scene.mouth.scaleY);
  roundRect(context, scene.mouth.x, scene.mouth.y, scene.mouth.width, scene.mouth.height, scene.mouth.radius);
  context.restore();
}

useEventListener(window, "pointermove", setTarget, { passive: true });
useEventListener(document.documentElement, "pointerleave", reset);
useEventListener(window, "blur", reset);
useResizeObserver(portrait, resizeCanvas);
onMounted(resizeCanvas);
watch(reduced, () => {
  dirty = true;
  activeAction = undefined;
  queuedAction = undefined;
  reducedCue = undefined;
  if (reducedCueTimer) clearTimeout(reducedCueTimer);
  reducedCueTimer = undefined;
});
onBeforeUnmount(() => {
  if (reducedCueTimer) clearTimeout(reducedCueTimer);
});

useRafFn(() => {
  if (reduced.value) {
    if (!dirty) return;
    target.x = 0;
    target.y = 0;
    current.x = 0;
    current.y = 0;
    blinkScale = 1;
    draw(performance.now());
    dirty = false;
    return;
  }
  const now = performance.now();
  const delta = Math.min(48, lastFrame ? now - lastFrame : 16);
  lastFrame = now;
  const ease = 1 - Math.exp(-delta / 92);
  current.x += (target.x - current.x) * ease;
  current.y += (target.y - current.y) * ease;

  if (!nextBlink) nextBlink = now + 2600;
  if (blinkStarted < 0 && now >= nextBlink) blinkStarted = now;
  if (blinkStarted >= 0) {
    const progress = Math.min(1, (now - blinkStarted) / 170);
    blinkScale = 1 - Math.sin(progress * Math.PI) * .91;
    if (progress === 1) {
      blinkStarted = -1;
      nextBlink = now + 3000 + Math.random() * 1800;
    }
  }
  finishExpiredAction(now);
  draw(now);
});
</script>

<style scoped>
.th-assistant-portrait {
  display: block; width: min(192px, 22vh, 100%); aspect-ratio: 64 / 55; margin: 0 auto;
  padding: 0; border: 0; border-radius: 8px; background: transparent; cursor: pointer;
}
.th-assistant-portrait-canvas {
  display: block; width: 100%; height: 100%; transform-origin: 50% 84%;
  animation:
    th-assistant-enter-y 760ms both,
    th-assistant-enter-scale 760ms cubic-bezier(.25, .6, .35, 1) both,
    th-assistant-enter-fade 200ms ease-out both;
}
.th-assistant-portrait:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

@keyframes th-assistant-enter-y {
  0% { translate: 0 8px; animation-timing-function: cubic-bezier(.2, .7, .35, 1); }
  36% { translate: 0 -16px; animation-timing-function: cubic-bezier(.45, 0, .55, 1); }
  100% { translate: 0 0; }
}

@keyframes th-assistant-enter-scale { from { scale: .7; } to { scale: 1; } }

@keyframes th-assistant-enter-fade { from { opacity: 0; } to { opacity: 1; } }

@media (prefers-reduced-motion: reduce) {
  .th-assistant-portrait-canvas { animation: none; }
}
</style>
