import assert from "node:assert/strict";
import test from "node:test";

import {
  canActOnThMiniAppStoreCandidate,
  findInstalledStoreApp,
  selectedThMiniAppStoreVersion,
  thMiniAppStoreCandidateLabel,
  thMiniAppStoreCandidateSources,
  thMiniAppStoreCandidateState,
} from "../src/apps/control-plane/thMiniAppStoreModel.ts";

function version(versionNumber, sourceIds = ["source_official"], overrides = {}) {
  return {
    version: versionNumber,
    name: `Mini App ${versionNumber}`,
    sizeBytes: 1200,
    sourceIds,
    ...overrides,
  };
}

function candidate(overrides = {}) {
  return {
    miniAppId: "mia_demo",
    versions: [version("1.0.0"), version("1.1.0")],
    selectedVersion: "1.1.0",
    ...overrides,
  };
}

function installed(overrides = {}) {
  return {
    id: "th_mini_app_1",
    instanceId: "ins_1",
    name: "Demo",
    revision: 1,
    stateRevision: 1,
    retention: "saved",
    status: "active",
    frontend: { kind: "frontend", digest: `sha256:${"a".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    hasBackend: false,
    storeOrigin: { miniAppId: "mia_demo", version: "1.0.0", locallyModified: false },
    idleSinceAt: "2026-12-18T00:00:00.000Z",
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
    ...overrides,
  };
}

test("th-mini-app store candidate states distinguish install, update, current, conflict, and downgrade", () => {
  const base = candidate();
  assert.equal(selectedThMiniAppStoreVersion(base)?.version, "1.1.0");
  assert.equal(selectedThMiniAppStoreVersion(candidate({ conflict: { code: "same_version_mismatch", message: "mismatch", version: "1.1.0", sourceIds: ["a", "b"] } })), undefined);

  assert.equal(thMiniAppStoreCandidateState(base, undefined), "install");
  assert.equal(canActOnThMiniAppStoreCandidate("install"), true);

  assert.equal(thMiniAppStoreCandidateState(base, installed({ storeOrigin: { miniAppId: "mia_demo", version: "1.0.0", locallyModified: false } })), "update");
  assert.equal(thMiniAppStoreCandidateState(base, installed({ storeOrigin: { miniAppId: "mia_demo", version: "1.1.0", locallyModified: false } })), "current");
  assert.equal(thMiniAppStoreCandidateState(base, installed({ storeOrigin: { miniAppId: "mia_demo", version: "1.1.0", locallyModified: true } })), "update");

  const installedNewer = installed({ storeOrigin: { miniAppId: "mia_demo", version: "2.0.0", locallyModified: false } });
  assert.equal(thMiniAppStoreCandidateState(base, installedNewer), "downgrade");
  const samePrecedenceDifferentExact = installed({ storeOrigin: { miniAppId: "mia_demo", version: "1.1.0+build.1", locallyModified: false } });
  const buildVariant = candidate({ versions: [version("1.1.0+build.2")], selectedVersion: "1.1.0+build.2" });
  assert.equal(thMiniAppStoreCandidateState(buildVariant, samePrecedenceDifferentExact), "conflict");

  const conflict = candidate({ conflict: { code: "same_version_mismatch", message: "mismatch", version: "1.1.0", sourceIds: ["a", "b"] } });
  assert.equal(thMiniAppStoreCandidateState(conflict, installed()), "conflict");
  assert.equal(canActOnThMiniAppStoreCandidate("conflict"), false);
  assert.equal(canActOnThMiniAppStoreCandidate("downgrade"), false);

  assert.equal(thMiniAppStoreCandidateState(candidate({ versions: [version("1.0.0")], selectedVersion: undefined }), undefined), "unavailable");
  assert.equal(thMiniAppStoreCandidateState(base, installed({ status: "archived" })), "archived");
});

test("th-mini-app store matching uses miniAppId and never adopts a local App", () => {
  const local = installed({ storeOrigin: undefined });
  assert.equal(findInstalledStoreApp([local], "mia_demo"), undefined);
  assert.equal(findInstalledStoreApp([installed()], "mia_demo")?.id, "th_mini_app_1");
  assert.equal(findInstalledStoreApp([installed({ storeOrigin: { miniAppId: "mia_other", version: "1.0.0", locallyModified: false } })], "mia_demo"), undefined);
});

test("th-mini-app store candidate provenance and localized labels honor fallback", () => {
  const item = candidate({
    versions: [version("1.1.0", ["source_official", "source_team"], {
      name: "Default Name",
      localizedNames: { "zh-CN": "中文名称" },
      description: "Default description",
      localizedDescriptions: { "zh-CN": "中文说明" },
    })],
    selectedVersion: "1.1.0",
  });
  const sources = [
    { id: "source_official", kind: "official", url: "https://example.com/official.json", enabled: true, status: "ready" },
    { id: "source_team", kind: "third-party", url: "https://example.com/team.json", enabled: true, status: "stale" },
  ];
  assert.deepEqual(thMiniAppStoreCandidateSources(item, sources).map((source) => source.id), ["source_official", "source_team"]);
  assert.deepEqual(thMiniAppStoreCandidateLabel(item, "zh-CN"), { name: "中文名称", description: "中文说明" });
  assert.deepEqual(thMiniAppStoreCandidateLabel(item, "fr-FR"), { name: "Default Name", description: "Default description" });
});
