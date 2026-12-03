import {
  assistantPortraitActionDuration,
  pickAssistantPortraitAction,
  type AssistantPortraitActionId,
} from "./actions.ts";

export * from "./actions.ts";

export type AssistantPortraitPoint = [number, number];
export type AssistantPortraitProjected = { x: number; y: number; z: number };
export type AssistantPortraitDirection = -1 | 1;
export type AssistantPortraitReducedCue = "blink" | "blush";
export type AssistantPortraitPose = {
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
export type AssistantPortraitActiveAction = {
  id: AssistantPortraitActionId;
  direction: AssistantPortraitDirection;
  startedAt: number;
  duration: number;
};
export type AssistantPortraitRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  color: string;
};
export type AssistantPortraitFrame = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type AssistantPortraitScene = {
  entranceProgress: number;
  entranceRemaining: number;
  shadow: {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    opacity: number;
  };
  walls: AssistantPortraitProjected[][];
  face: AssistantPortraitProjected[];
  faceMatrix: readonly [number, number, number, number, number, number];
  faceMatrix3: readonly [number, number, number, number, number, number, number, number, number];
  bodyOpacity: number;
  bodyColor: string;
  wallColor: string;
  wallStrokeWidth: number;
  shadowColor: string;
  detailBar: AssistantPortraitRect;
  cheeks: {
    centers: readonly [number, number];
    rect: AssistantPortraitRect;
    scale: number;
  };
  eyes: {
    centers: readonly [number, number];
    rect: AssistantPortraitRect;
    highlight: AssistantPortraitRect;
    shiftX: number;
    shiftY: number;
    scaleY: number;
  };
  mouth: AssistantPortraitRect & { scaleY: number };
};

export const ASSISTANT_PORTRAIT_ENTRANCE_DURATION = 440;
export const ASSISTANT_PORTRAIT_CONTENT_HEIGHT = 55;
export const ASSISTANT_PORTRAIT_ASPECT_RATIO = 64 / ASSISTANT_PORTRAIT_CONTENT_HEIGHT;
export const ASSISTANT_PORTRAIT_SHADOW_COLOR = "#1e2032";

const CORNERS: AssistantPortraitPoint[] = [[18,12],[46,12],[46,16],[53,16],[53,21],[58,21],[58,39],[54,39],[54,45],[47,45],[47,49],[28,49],[28,52],[24,52],[24,55],[18,55],[18,47],[11,47],[11,41],[6,41],[6,22],[11,22],[11,16],[18,16]];
const CONTENT_TOP = 21.7;
const CONTENT_BOTTOM = -30.6;
const CONTOUR = buildContour();

function buildContour() {
  const local = CORNERS.map(([x, y]) => ({ x: x - 32, y: 32 - y }));
  const points: AssistantPortraitPoint[] = [];
  for (const [index, corner] of local.entries()) {
    const previous = local[(index + local.length - 1) % local.length];
    const next = local[(index + 1) % local.length];
    const toward = (neighbor: { x: number; y: number }) => {
      const length = Math.hypot(neighbor.x - corner.x, neighbor.y - corner.y);
      return [corner.x + (neighbor.x - corner.x) / length * .82, corner.y + (neighbor.y - corner.y) / length * .82] as AssistantPortraitPoint;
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

export function assistantPortraitClamp01(value: number) {
  "worklet";
  return Math.max(0, Math.min(1, value));
}

function smoothstep(value: number) {
  "worklet";
  const step = assistantPortraitClamp01(value);
  return step * step * (3 - 2 * step);
}

export function assistantPortraitIdlePose(): AssistantPortraitPose {
  "worklet";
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

export function assistantPortraitPoseForAction(
  action: AssistantPortraitActionId,
  progress: number,
  direction: AssistantPortraitDirection,
): AssistantPortraitPose {
  "worklet";
  const pose = assistantPortraitIdlePose();
  const p = assistantPortraitClamp01(progress);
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
        const impact = Math.sin(assistantPortraitClamp01((p - landingStart) / (1 - landingStart)) * Math.PI);
        pose.squashX = 1 + .1 * impact;
        pose.squashY = 1 - .12 * impact;
        pose.shadow = 1 + .04 * impact;
      }
      break;
    }
    case "tilt": {
      const enter = smoothstep(p / .22);
      const leave = smoothstep((p - .64) / .36);
      const amount = enter * (1 - leave);
      pose.roll = -direction * .1 * amount;
      pose.pitch = .02 * amount;
      pose.yaw = -direction * .035 * amount;
      pose.gazeX = direction * .6 * amount;
      pose.scale = 1 - .022 * amount;
      break;
    }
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
      const yawn = Math.sin(Math.PI * assistantPortraitClamp01((p - .08) / .84));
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

function signedArea(points: AssistantPortraitProjected[]) {
  "worklet";
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    const next = points[(index + 1) % points.length];
    area += point.x * next.y - next.x * point.y;
  }
  return area;
}

export function assistantPortraitScene(input: {
  width: number;
  height: number;
  now: number;
  entranceStarted?: number;
  currentX: number;
  currentY: number;
  blinkScale: number;
  activeAction?: AssistantPortraitActiveAction;
  reducedCue?: AssistantPortraitReducedCue;
  reduceMotion: boolean;
}): AssistantPortraitScene {
  "worklet";
  const { width, height, now, currentX, currentY } = input;
  const entranceStarted = input.reduceMotion
    ? now - ASSISTANT_PORTRAIT_ENTRANCE_DURATION
    : input.entranceStarted ?? now;
  const entranceProgress = Math.min(1, (now - entranceStarted) / ASSISTANT_PORTRAIT_ENTRANCE_DURATION);
  const entranceRemaining = (1 - entranceProgress) ** 3;
  const scale = Math.min(width / 64, height / ASSISTANT_PORTRAIT_CONTENT_HEIGHT);
  const actionProgress = input.activeAction && !input.reduceMotion
    ? assistantPortraitClamp01((now - input.activeAction.startedAt) / input.activeAction.duration)
    : 0;
  const pose = input.activeAction && !input.reduceMotion
    ? assistantPortraitPoseForAction(input.activeAction.id, actionProgress, input.activeAction.direction)
    : assistantPortraitIdlePose();
  const portraitScale = scale * (1 - .14 * entranceRemaining) * pose.scale;
  const centerX = width / 2;
  const centerY = height / 2 + scale * (CONTENT_TOP + CONTENT_BOTTOM) / 2;
  const bob = input.reduceMotion ? 0 : Math.sin(now / 540) * .9;
  const reducedBlink = input.reducedCue === "blink" ? .08 : 1;
  const reducedCheek = input.reducedCue === "blush" ? 1 : 0;
  const offsetX = currentX * 1.15 + pose.offsetX;
  const offsetY = bob - 7 * entranceRemaining + pose.offsetY;
  const yaw = -.12 + currentX * .24 + pose.yaw;
  const pitch = .20 + currentY * .12 + pose.pitch;
  const roll = .045 + pose.roll;
  const cosX = Math.cos(pitch), sinX = Math.sin(pitch);
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  const cosZ = Math.cos(roll), sinZ = Math.sin(roll);
  const project = (x: number, y: number, z: number): AssistantPortraitProjected => {
    const x0 = x * pose.squashX + offsetX, y0 = y * pose.squashY + offsetY;
    const x1 = x0 * cosZ - y0 * sinZ;
    const y1 = x0 * sinZ + y0 * cosZ;
    const x2 = x1 * cosY + z * sinY;
    const z2 = -x1 * sinY + z * cosY;
    const y3 = y1 * cosX - z2 * sinX;
    const z3 = y1 * sinX + z2 * cosX;
    return { x: centerX + x2 * portraitScale, y: centerY - y3 * portraitScale, z: z3 };
  };

  const shadowScale = (1 - Math.min(.28, Math.max(0, pose.offsetY) / 40)) * pose.shadow;
  const front = CONTOUR.map(([x, y]) => project(x, y, 4));
  const back = CONTOUR.map(([x, y]) => project(x, y, -4));
  const frontArea = signedArea(front);
  const walls: AssistantPortraitProjected[][] = [];
  for (let index = 0; index < front.length; index++) {
    const next = (index + 1) % front.length;
    const wall = [front[index], front[next], back[next], back[index]];
    if (Math.sign(signedArea(wall)) === Math.sign(frontArea)) continue;
    walls.push(wall);
  }

  const origin = project(0, 0, 4);
  const unitX = project(1, 0, 4);
  const unitY = project(0, 1, 4);
  const a = unitX.x - origin.x;
  const b = unitX.y - origin.y;
  const c = unitY.x - origin.x;
  const d = unitY.y - origin.y;
  const cheekAmount = Math.max(pose.cheek, reducedCheek);
  const cheekScale = 1 + .45 * cheekAmount;
  const eyeShiftX = currentX * 1.2 + pose.gazeX;
  const eyeShiftY = -currentY * .8 + pose.gazeY;

  return {
    entranceProgress,
    entranceRemaining,
    shadow: {
      cx: centerX,
      cy: centerY + 28 * scale,
      rx: 17 * scale * shadowScale * (1 - .22 * entranceRemaining),
      ry: 2.2 * scale * shadowScale,
      opacity: (1 - .65 * entranceRemaining) * .09,
    },
    walls,
    face: front,
    faceMatrix: [a, b, c, d, origin.x, origin.y],
    faceMatrix3: [a, c, origin.x, b, d, origin.y, 0, 0, 1],
    bodyOpacity: Math.min(1, .18 + entranceProgress * 2),
    bodyColor: "#9fb8f1",
    wallColor: "#687ead",
    wallStrokeWidth: .7,
    shadowColor: ASSISTANT_PORTRAIT_SHADOW_COLOR,
    detailBar: { x: -18, y: 15.1, width: 12, height: 1.5, radius: .75, color: "#eaf0ff" },
    cheeks: {
      centers: [-14, 14],
      rect: {
        x: -2.1,
        y: -.7,
        width: 4.2,
        height: 1.4,
        radius: .7,
        color: cheekAmount > 0
          ? `rgb(${Math.round(232 + 8 * cheekAmount)} ${Math.round(172 - 35 * cheekAmount)} ${Math.round(189 - 20 * cheekAmount)})`
          : "#e8acbd",
      },
      scale: cheekScale,
    },
    eyes: {
      centers: [-10, 10],
      rect: { x: -2, y: -3.5, width: 4, height: 7, radius: .6, color: "#2c3350" },
      highlight: { x: -1.2, y: 1.1, width: 1.2, height: 1.2, radius: .25, color: "#fff" },
      shiftX: eyeShiftX,
      shiftY: eyeShiftY,
      scaleY: Math.min(input.blinkScale, pose.blink, reducedBlink),
    },
    mouth: { x: -1.8, y: -.7, width: 3.6, height: 1.4, radius: .7, color: "#2c3350", scaleY: pose.mouth },
  };
}

export function assistantPortraitLookTarget(
  pageX: number,
  pageY: number,
  frame: AssistantPortraitFrame,
): { x: number; y: number } {
  "worklet";
  const centerX = frame.x + frame.width / 2;
  const centerY = frame.y + frame.height / 2;
  const width = Math.max(1, frame.width) * 1.2;
  const height = Math.max(1, frame.height) * 1.2;
  return {
    x: Math.max(-1, Math.min(1, (pageX - centerX) / width)),
    y: Math.max(-1, Math.min(1, (pageY - centerY) / height)),
  };
}

export function assistantPortraitActiveAction(
  id: AssistantPortraitActionId,
  direction: AssistantPortraitDirection,
  startedAt: number,
): AssistantPortraitActiveAction {
  "worklet";
  return { id, direction, startedAt, duration: assistantPortraitActionDuration(id) };
}
