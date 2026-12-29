import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { instances as english } from "../src/i18n/locales/en-US/instances.ts";
import { instances as chinese } from "../src/i18n/locales/zh-CN/instances.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const section = read("src/apps/control-plane/instance-settings/InstanceThMiniAppsStoreSection.vue");
const catalog = read("src/apps/control-plane/shared/ThMiniAppsCatalog.vue");
const card = read("src/apps/control-plane/shared/ThMiniAppCard.vue");
const management = read("src/apps/control-plane/instance-settings/InstanceThMiniAppsSettingsSection.vue");
const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");
const catalogHook = read("src/apps/control-plane/useThMiniAppCatalog.ts");
const events = read("src/apps/control-plane/useControlPlaneEvents.ts");

test("the catalog loads the store on entry, retries enabled sources and opens installed apps", () => {
  assert.match(catalog, /<InstanceThMiniAppsStoreSection v-model:search="search" embedded/);
  assert.match(section, /onMounted\(\(\) => \{ void props\.ensureStore\(\)/);
  assert.match(section, /for \(const source of enabledSources\.value\) await props\.refreshSource\(source\.id\)/);
  assert.match(section, /<Dialog v-model:open="sourcesOpen">[\s\S]*?<DialogTrigger as-child>/);
  assert.match(section, /v-if="unavailable"[\s\S]*?@click="refreshStoreSnapshot"[\s\S]*?v-else-if="!filteredCandidates\.length"/);
  assert.match(section, /view\.state === 'current' && view\.installed[\s\S]*?\$emit\('open', view\.installed\.id\)/);
});

test("catalog and store labels resolve in both supported locales", () => {
  const keys = new Set(Array.from([catalog, card, section, management].join("\n").matchAll(/instances\.settings\.(\w+)/g), (match) => match[1]));
  assert.ok(keys.has("miniSearchStore"));
  for (const [locale, messages] of Object.entries({ english, chinese })) {
    for (const key of keys) assert.ok(messages.settings[key]?.trim(), `${locale}: missing instances.settings.${key}`);
  }
});

test("th-mini-app store UI locks the official source while managing third-party sources", () => {
  const actions = section.match(/<div class="th-mini-app-store-actions">[\s\S]*?<\/div>/)?.[0] || "";
  assert.match(actions, /v-if="source\.kind !== 'official'"[\s\S]*?@click="toggleSource\(source\)"/);
  assert.match(actions, /v-if="source\.kind !== 'official'"[\s\S]*?@click="openRemoveSource\(source\)"/);
  assert.match(actions, /@click="refreshSource\(source\)"/);
  assert.match(section, /props\.addSource\(\{ url \}\)/);
  assert.match(section, /props\.updateSource\(source\.id, \{ enabled: !source\.enabled \}\)/);
  assert.match(section, /props\.refreshSource\(source\.id\)/);
  assert.match(section, /props\.removeSource\(source\.id\)/);
  assert.match(section, /thMiniAppStoreTrustNotice/);
});

test("th-mini-app store UI never accepts a package URL and requires explicit overwrite confirmation", () => {
  assert.doesNotMatch(section, /packageUrl|package\.url|packageUrlDraft/);
  assert.match(section, /<Checkbox :model-value="overwriteConfirmed"/);
  assert.match(section, /installRequiresOverwrite/);
  assert.match(section, /overwriteLocalChanges: installRequiresOverwrite\.value && overwriteConfirmed\.value/);
  assert.match(section, /TH_MINI_APP_STORE_LOCAL_MODIFICATIONS/);
  assert.match(section, /forceOverwriteRequired\.value = true/);
  assert.match(section, /canActOnThMiniAppStoreCandidate/);
  assert.match(section, /clientRequestId: crypto\.randomUUID\(\)/);
  assert.match(section, /expectedRevision: view\.installed\.revision/);
});

test("th-mini-app store UI surfaces stale, conflict, and pending states", () => {
  assert.match(section, /staleSourceCount/);
  assert.match(section, /thMiniAppStoreStaleSourceNotice/);
  assert.match(section, /view\.candidate\.conflict/);
  assert.match(section, /thMiniAppStoreConflictBlocked/);
  assert.match(section, /installPending\.value/);
  assert.match(section, /:disabled="!installCanConfirm"/);
  assert.match(catalogHook, /await sync\.recover\(instanceId, \{ forceSnapshot: true \}\)/);
});

test("th-mini-app catalog revisions recover through the event socket and HTTP snapshot", () => {
  assert.match(events, /input\.thMiniAppStore\?\.recoverOpen\(\)/);
  assert.match(events, /event\.type === TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE\)[\s\S]*?input\.thMiniAppStore\?\.applyEvent\(event\.payload\)/);
  assert.match(events, /event\.type === TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE\)[\s\S]*?recoverOpen\(\)/);
  const catalogBranch = events.indexOf("event.type === TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE");
  const prefixBranch = events.indexOf('event.type?.startsWith("th-mini-app.")');
  assert.ok(catalogBranch >= 0 && prefixBranch > catalogBranch);
});

test("instance settings and workbench wire the shared store catalog and install command", () => {
  assert.match(dialog, /<InstanceThMiniAppsSettingsSection/);
  assert.match(dialog, /:store-snapshot="thMiniAppStoreSnapshot"/);
  assert.match(dialog, /:ensure-store="ensureThMiniAppStore"/);
  assert.match(workbench, /thMiniAppCatalog\.storeSnapshot\.value/);
  assert.match(workbench, /thMiniAppCatalog\.installFromStore/);
  assert.match(workbench, /thMiniAppCatalog\.applyStoreEvent/);
  assert.match(workbench, /thMiniAppCatalog\.recoverStoreOpen/);
});
