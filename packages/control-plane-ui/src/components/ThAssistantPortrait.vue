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
  assistantPortraitActionDuration,
  pickAssistantPortraitAction,
  type AssistantPortraitActionId,
} from "./assistantPortraitActions";

type Point = [number, number];
type Projected = { x: number; y: number; z: number };
type AssistantPortraitPose = {
  offsetX: number;
  offsetY: number;
  yaw: number;
  pitch: number;
  roll: number;
  scale: number;
  shadow: number;
  squashX: number;
  squashY: number;
  blink: number;
  gazeX: number;
  gazeY: number;
  cheek: number;
  mouth: number;
};
type ActiveAssistantPortraitAction = {
  id: AssistantPortraitActionId;
  direction: -1 | 1;
  startedAt: number;
  duration: number;
};
type ReducedMotionCue = "blink" | "blush";
type QueuedAssistantPortraitAction = {
  id: AssistantPortraitActionId;
  direction: -1 | 1;
};

const { t } = useI18n();
const portrait = ref<HTMLButtonElement>();
const canvasEl = ref<HTMLCanvasElement>();
const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
const target = { x: 0, y: 0 };
const current = { x: 0, y: 0 };
const ENTRANCE_DURATION = 440;
let entranceStarted: number | undefined;
let nextBlink = 0;
let blinkStarted = -1;
let lastFrame = 0;
let blinkScale = 1;
let dirty = true;
let sized = false;
let activeAction: ActiveAssistantPortraitAction | undefined;
let queuedAction: QueuedAssistantPortraitAction | undefined;
let lastActionId: AssistantPortraitActionId | undefined;
let reducedCue: ReducedMotionCue | undefined;
let reducedCueTimer: ReturnType<typeof setTimeout> | undefined;

const CORNERS: Point[] = [[18,12],[46,12],[46,16],[53,16],[53,21],[58,21],[58,39],[54,39],[54,45],[47,45],[47,49],[28,49],[28,52],[24,52],[24,55],[18,55],[18,47],[11,47],[11,41],[6,41],[6,22],[11,22],[11,16],[18,16]];
// Vertical world-space bounds of the drawn portrait, ground shadow included.
// The canvas aspect ratio is cropped to CONTENT_HEIGHT so its transparent
// padding does not add layout height above the portrait.
const CONTENT_TOP = 21.7;
const CONTENT_BOTTOM = -30.6;
const CONTENT_HEIGHT = 55;
const CONTOUR = buildContour();

function buildContour() {
  const local = CORNERS.map(([x, y]) => ({ x: x - 32, y: 32 - y }));
  const points: Point[] = [];
  for (const [index, corner] of local.entries()) {
    const previous = local[(index + local.length - 1) % local.length];
    const next = local[(index + 1) % local.length];
    const toward = (neighbor: { x: number; y: number }) => {
      const length = Math.hypot(neighbor.x - corner.x, neighbor.y - corner.y);
      return [corner.x + (neighbor.x - corner.x) / length * .82, corner.y + (neighbor.y - corner.y) / length * .82] as Point;
    };
    const before = toward(previous);
    const after = toward(next);
    for (let step = 0; step <= 4; step++) {
      const progress = step / 4;
      const inverse = 1 - progress;
      points.push([
        inverse * inverse * before[0] + 2 * inverse * progress * corner.x + progress * progress * after[0],
        inverse * inverse * before[1] + 2 * inverse * progress * corner.y + progress * progress * after[1],
      ]);
    }
  }
  return points;
}

function axis(distance: number, size: number) { return Math.max(-1, Math.min(1, distance / (size * 1.2))); }
function setTarget(event: PointerEvent) {
  if (!portrait.value || reduced.value || event.pointerType === "touch") return;
  const bounds = portrait.value.getBoundingClientRect();
  target.x = axis(event.clientX - bounds.left - bounds.width / 2, bounds.width);
  target.y = axis(event.clientY - bounds.top - bounds.height / 2, bounds.height);
}
function reset() { target.x = 0; target.y = 0; }

function clamp01(value: number) { return Math.max(0, Math.min(1, value)); }
function smoothstep(value: number) {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

function idlePose(): AssistantPortraitPose {
  return {
    offsetX: 0,
    offsetY: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    scale: 1,
    shadow: 1,
    squashX: 1,
    squashY: 1,
    blink: 1,
    gazeX: 0,
    gazeY: 0,
    cheek: 0,
    mouth: 1,
  };
}

function poseForAction(
  action: AssistantPortraitActionId,
  progress: number,
  direction: -1 | 1,
): AssistantPortraitPose {
  const pose = idlePose();
  const p = clamp01(progress);
  const wave = Math.sin(p * Math.PI);
  switch (action) {
    case "greet":
      pose.yaw = Math.sin(p * Math.PI * 2) * (1 - p) * .045;
      pose.roll = .018 * wave;
      pose.blink = 1 - Math.sin(Math.min(1, p / .28) * Math.PI) * .91;
      break;
    case "hop": {
      const crouchEnd = .18;
      const landingStart = .74;
      if (p < crouchEnd) {
        const crouch = Math.sin((p / crouchEnd) * Math.PI / 2);
        pose.offsetY = -1.6 * crouch;
        pose.squashX = 1 + .07 * crouch;
        pose.squashY = 1 - .1 * crouch;
      } else if (p < landingStart) {
        const flight = (p - crouchEnd) / (landingStart - crouchEnd);
        const airborne = Math.sin(flight * Math.PI);
        const crouchRemaining = (1 - flight) ** 2;
        pose.offsetY = -1.6 * (1 - flight) + 4.4 * airborne;
        pose.scale = 1 - .1 * airborne;
        pose.shadow = 1 - .18 * airborne;
        pose.squashX = 1 + .07 * crouchRemaining - .02 * airborne;
        pose.squashY = 1 - .1 * crouchRemaining + .03 * airborne;
        pose.roll = -.012 * airborne;
      } else {
        const impact = Math.sin(clamp01((p - landingStart) / (1 - landingStart)) * Math.PI);
        pose.squashX = 1 + .1 * impact;
        pose.squashY = 1 - .12 * impact;
        pose.shadow = 1 + .04 * impact;
      }
      break;
    }
    case "tilt":
      {
        const enter = smoothstep(p / .22);
        const leave = smoothstep((p - .64) / .36);
        const amount = enter * (1 - leave);
        pose.roll = -direction * .1 * amount;
        pose.pitch = .02 * amount;
        pose.yaw = -direction * .035 * amount;
        pose.gazeX = direction * .6 * amount;
        pose.scale = 1 - .022 * amount;
      }
      break;
    case "blush":
      pose.yaw = -.07 * wave;
      pose.pitch = .02 * wave;
      pose.roll = .03 * wave;
      pose.gazeX = -.5 * wave;
      pose.gazeY = -.8 * wave;
      pose.blink = 1 - .35 * wave;
      pose.cheek = wave;
      break;
    case "yawn": {
      const yawn = Math.sin(Math.PI * clamp01((p - .08) / .84));
      pose.pitch = .1 * yawn;
      pose.offsetY = -1.2 * yawn;
      pose.roll = .02 * yawn;
      pose.blink = 1 - .88 * yawn;
      pose.mouth = 1 + 1.6 * yawn;
      pose.cheek = .15 * yawn;
      break;
    }
  }
  return pose;
}

function beginAction(id: AssistantPortraitActionId, direction: -1 | 1, startedAt: number) {
  activeAction = { id, direction, startedAt, duration: assistantPortraitActionDuration(id) };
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

function clickDirection(event?: MouseEvent): -1 | 1 {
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
function signedArea(points: Projected[]) {
  return points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point.x * next.y - next.x * point.y;
  }, 0);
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
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  entranceStarted ??= now;
  if (reduced.value) entranceStarted = now - ENTRANCE_DURATION;
  const entranceProgress = Math.min(1, (now - entranceStarted) / ENTRANCE_DURATION);
  const entranceRemaining = (1 - entranceProgress) ** 3;
  const scale = Math.min(width / 64, height / CONTENT_HEIGHT);
  const actionProgress = activeAction && !reduced.value
    ? clamp01((now - activeAction.startedAt) / activeAction.duration)
    : 0;
  const pose = activeAction && !reduced.value
    ? poseForAction(activeAction.id, actionProgress, activeAction.direction)
    : idlePose();
  const portraitScale = scale * (1 - .14 * entranceRemaining) * pose.scale;
  const viewport = {
    centerX: width / 2,
    centerY: height / 2 + scale * (CONTENT_TOP + CONTENT_BOTTOM) / 2,
  };
  const bob = reduced.value ? 0 : Math.sin(now / 540) * .42;
  const reducedBlink = reducedCue === "blink" ? .08 : 1;
  const reducedCheek = reducedCue === "blush" ? 1 : 0;
  const offsetX = current.x * 1.15 + pose.offsetX;
  const offsetY = bob - 7 * entranceRemaining + pose.offsetY;
  const yaw = -.12 + current.x * .24 + pose.yaw;
  const pitch = .20 + current.y * .12 + pose.pitch;
  const roll = .045 + pose.roll;
  const cosX = Math.cos(pitch), sinX = Math.sin(pitch);
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  const cosZ = Math.cos(roll), sinZ = Math.sin(roll);
  const project = (x: number, y: number, z: number): Projected => {
    const x0 = x * pose.squashX + offsetX, y0 = y * pose.squashY + offsetY;
    const x1 = x0 * cosZ - y0 * sinZ;
    const y1 = x0 * sinZ + y0 * cosZ;
    const x2 = x1 * cosY + z * sinY;
    const z2 = -x1 * sinY + z * cosY;
    const y3 = y1 * cosX - z2 * sinX;
    const z3 = y1 * sinX + z2 * cosX;
    return { x: viewport.centerX + x2 * portraitScale, y: viewport.centerY - y3 * portraitScale, z: z3 };
  };
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.globalAlpha = 1 - .65 * entranceRemaining;
  context.fillStyle = "rgb(30 32 50 / 9%)";
  context.beginPath();
  const shadowScale = (1 - Math.min(.28, Math.max(0, pose.offsetY) / 40)) * pose.shadow;
  context.ellipse(viewport.centerX, viewport.centerY + 28 * scale, 17 * scale * shadowScale * (1 - .22 * entranceRemaining), 2.2 * scale * shadowScale, 0, 0, Math.PI * 2);
  context.fill();

  context.globalAlpha = Math.min(1, .18 + entranceProgress * 2);
  const front = CONTOUR.map(([x, y]) => project(x, y, 4));
  const back = CONTOUR.map(([x, y]) => project(x, y, -4));
  const frontArea = signedArea(front);
  context.fillStyle = "#687ead";
  context.strokeStyle = "#687ead";
  context.lineWidth = .7;
  for (let index = 0; index < front.length; index++) {
    const next = (index + 1) % front.length;
    const wall = [front[index], front[next], back[next], back[index]];
    if (Math.sign(signedArea(wall)) === Math.sign(frontArea)) continue;
    context.beginPath();
    context.moveTo(wall[0].x, wall[0].y);
    for (const point of wall.slice(1)) context.lineTo(point.x, point.y);
    context.closePath();
    context.fill();
    context.stroke();
  }
  context.fillStyle = "#9fb8f1";
  context.beginPath();
  context.moveTo(front[0].x, front[0].y);
  for (const point of front.slice(1)) context.lineTo(point.x, point.y);
  context.closePath();
  context.fill();

  const origin = project(0, 0, 4);
  const unitX = project(1, 0, 4);
  const unitY = project(0, 1, 4);
  context.setTransform(
    ratio * (unitX.x - origin.x), ratio * (unitX.y - origin.y),
    ratio * (unitY.x - origin.x), ratio * (unitY.y - origin.y),
    ratio * origin.x, ratio * origin.y,
  );
  context.fillStyle = "#eaf0ff";
  roundRect(context, -18, 15.1, 12, 1.5, .75);
  const cheekAmount = Math.max(pose.cheek, reducedCheek);
  const cheekScale = 1 + .45 * cheekAmount;
  context.fillStyle = cheekAmount > 0
    ? `rgb(${Math.round(232 + 8 * cheekAmount)} ${Math.round(172 - 35 * cheekAmount)} ${Math.round(189 - 20 * cheekAmount)})`
    : "#e8acbd";
  for (const center of [-14, 14]) {
    context.save();
    context.translate(center, -2.7);
    context.scale(cheekScale, cheekScale);
    roundRect(context, -2.1, -.7, 4.2, 1.4, .7);
    context.restore();
  }
  const eyeShiftX = current.x * 1.2 + pose.gazeX;
  const eyeShiftY = -current.y * .8 + pose.gazeY;
  const eyeBlink = Math.min(blinkScale, pose.blink, reducedBlink);
  context.fillStyle = "#2c3350";
  for (const center of [-10, 10]) {
    context.save();
    context.translate(center + eyeShiftX, 3.5 + eyeShiftY);
    context.scale(1, eyeBlink);
    roundRect(context, -2, -3.5, 4, 7, .6);
    context.fillStyle = "#fff";
    roundRect(context, -1.2, 1.1, 1.2, 1.2, .25);
    context.fillStyle = "#2c3350";
    context.restore();
  }
  context.save();
  context.translate(0, -4.1);
  context.scale(1, pose.mouth);
  roundRect(context, -1.8, -.7, 3.6, 1.4, .7);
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
