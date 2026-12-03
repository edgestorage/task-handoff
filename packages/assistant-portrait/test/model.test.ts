import assert from "node:assert/strict";
import test from "node:test";
import {
  assistantPortraitActionDuration,
  assistantPortraitActionIds,
  assistantPortraitActiveAction,
  assistantPortraitLookTarget,
  assistantPortraitScene,
  pickAssistantPortraitAction,
} from "../src/index.ts";

test("builds a stable idle scene from the shared portrait model", () => {
  const scene = assistantPortraitScene({
    width: 192,
    height: 192 / (64 / 55),
    now: 2000,
    entranceStarted: 1500,
    currentX: 0,
    currentY: 0,
    blinkScale: 1,
    reduceMotion: false,
  });

  assert.equal(scene.entranceProgress, 1);
  assert.equal(scene.entranceRemaining, 0);
  assert.ok(scene.walls.length > 0);
  assert.equal(scene.face.length, 120);
  assert.ok(scene.shadow.rx > 0);
  assert.ok(scene.faceMatrix[0] > 0);
  assert.equal(scene.faceMatrix3[8], 1);
  assert.equal(scene.eyes.scaleY, 1);
});

test("action poses affect the projected portrait and face details", () => {
  const idle = assistantPortraitScene({
    width: 176,
    height: 176 / (64 / 55),
    now: 1000,
    entranceStarted: 1000,
    currentX: 0,
    currentY: 0,
    blinkScale: 1,
    reduceMotion: true,
  });
  const yawn = assistantPortraitScene({
    width: 176,
    height: 176 / (64 / 55),
    now: 1000 + assistantPortraitActionDuration("yawn") / 2,
    entranceStarted: 1000,
    currentX: 0,
    currentY: 0,
    blinkScale: 1,
    activeAction: assistantPortraitActiveAction("yawn", 1, 1000),
    reduceMotion: false,
  });

  assert.ok(yawn.mouth.scaleY > idle.mouth.scaleY);
  assert.ok(yawn.eyes.scaleY < idle.eyes.scaleY);
  assert.notDeepEqual(yawn.face[0], idle.face[0]);
});

test("reduced motion uses static composition and cue-only feedback", () => {
  const blink = assistantPortraitScene({
    width: 176,
    height: 176 / (64 / 55),
    now: 9999,
    entranceStarted: 0,
    currentX: 1,
    currentY: 1,
    blinkScale: 1,
    reducedCue: "blink",
    reduceMotion: true,
  });

  assert.equal(blink.entranceProgress, 1);
  assert.equal(blink.entranceRemaining, 0);
  assert.equal(blink.eyes.scaleY, .08);
});

test("click actions exclude the previous action and expose bounded durations", () => {
  for (const [index, action] of assistantPortraitActionIds.entries()) {
    const picked = pickAssistantPortraitAction(() => (index + .5) / assistantPortraitActionIds.length, "greet");
    assert.notEqual(picked, "greet");
    assert.ok(assistantPortraitActionDuration(action) >= 500);
    assert.ok(assistantPortraitActionDuration(action) <= 1000);
  }
});

test("idle portrait floats with a visible vertical amplitude", () => {
  const sceneAt = (now: number) => assistantPortraitScene({
    width: 176,
    height: 176 / (64 / 55),
    now,
    entranceStarted: -10_000,
    currentX: 0,
    currentY: 0,
    blinkScale: 1,
    reduceMotion: false,
  });

  const top = sceneAt(540 * Math.PI / 2);
  const bottom = sceneAt(540 * Math.PI * 3 / 2);
  assert.ok(Math.abs(top.face[0].y - bottom.face[0].y) > 3.5);
});

test("maps full-screen touch coordinates into bounded portrait gaze", () => {
  const frame = { x: 100, y: 200, width: 160, height: 120 };
  assert.deepEqual(assistantPortraitLookTarget(180, 260, frame), { x: 0, y: 0 });

  const right = assistantPortraitLookTarget(260, 320, frame);
  const left = assistantPortraitLookTarget(100, 200, frame);
  assert.ok(right.x > 0 && right.y > 0);
  assert.ok(left.x < 0 && left.y < 0);
  assert.deepEqual(assistantPortraitLookTarget(10_000, 10_000, frame), { x: 1, y: 1 });
  assert.deepEqual(assistantPortraitLookTarget(-10_000, -10_000, frame), { x: -1, y: -1 });
});
