import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const root = new URL("../src/", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

test("goal badges tick locally and re-anchor on authoritative snapshots", () => {
  const badge = read("components/ai-session/AiSessionGoalBadge.vue");

  assert.match(badge, /useNow\(\{ interval: 1_000 \}\)/);
  assert.match(badge, /updateAiSessionGoalClockAnchor\(goalClock\.value, props\.goal\)/);
  assert.match(badge, /aiSessionGoalElapsedSeconds\(props\.goal, goalClock\.value, now\.value\.getTime\(\)\)/);
  assert.match(badge, /const seconds = elapsedSeconds\.value/);
  assert.doesNotMatch(badge, /const seconds = Math\.max\(0, Math\.floor\(props\.goal\?\.timeUsedSeconds/);
});
