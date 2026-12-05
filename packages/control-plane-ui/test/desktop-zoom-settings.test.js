import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const root = new URL("../src/", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

test("desktop zoom bridge sanitizes authoritative snapshots and actions", async (t) => {
  const calls = [];
  let notify;
  const snapshot = { factor: 1.25, factorStep: 1.05, level: 1.223901, minLevel: -8, maxLevel: 9, step: 0.267626, canZoomIn: true, canZoomOut: true };
  let getState = async () => ({ ok: true, ...snapshot });
  globalThis.window = {
    taskHandoffDesktop: {
      zoom: {
        getState: () => getState(),
        change: async (action) => {
          calls.push(action);
          return { ok: true, ...snapshot, level: action === "reset" ? 0 : 1.491527 };
        },
        onChanged: (listener) => {
          notify = listener;
          return () => { notify = undefined; };
        },
      },
    },
  };
  t.after(() => { delete globalThis.window; });

  const { canUseDesktopZoom, changeDesktopZoom, getDesktopZoomState, onDesktopZoomChanged } = await import("../src/lib/desktopBridge.ts");
  assert.equal(canUseDesktopZoom(), true);
  assert.deepEqual(await getDesktopZoomState(), { ok: true, ...snapshot });
  assert.deepEqual(await changeDesktopZoom({ type: "set", level: 1.491527 }), { ok: true, ...snapshot, level: 1.491527 });
  assert.deepEqual(calls, [{ type: "set", level: 1.491527 }]);

  const events = [];
  const unsubscribe = onDesktopZoomChanged((state) => events.push(state));
  notify(snapshot);
  notify({ ...snapshot, factor: 0 });
  assert.deepEqual(events, [snapshot]);
  unsubscribe();

  getState = async () => ({ ok: true, ...snapshot, factor: 0 });
  assert.deepEqual(await getDesktopZoomState(), { ok: false, code: "invalid-response" });
});

test("appearance preferences render a desktop-only native zoom control", () => {
  const appearance = read("apps/control-plane/settings/AppearanceSettingsSection.vue");
  const composable = read("apps/control-plane/settings/useControlPlaneZoom.ts");
  const zh = read("i18n/locales/zh-CN/settings.ts");
  const en = read("i18n/locales/en-US/settings.ts");

  assert.match(appearance, /v-if="zoomAvailable"[\s\S]*settings\.appearance\.zoom/);
  assert.match(appearance, /<Slider[\s\S]*:model-value="\[zoomLevel\]"[\s\S]*:min="zoomMinLevel"[\s\S]*:max="zoomMaxLevel"[\s\S]*@value-commit="commitZoomFromSlider"/);
  assert.match(appearance, /@click="resetZoom"/);
  assert.match(composable, /onDesktopZoomChanged\(applyState\)/);
  assert.match(composable, /changeDesktopZoom\(action\)/);
  assert.match(composable, /current\.factorStep \*\* \(\(draftLevel\.value - current\.level\) \/ current\.step\)/);
  assert.match(zh, /zoom: "界面缩放"/);
  assert.match(en, /zoom: "Interface scale"/);
});
