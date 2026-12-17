import assert from "node:assert/strict";
import test from "node:test";
import { normalizeControlledInstanceCapabilities, supportsControlledInstanceRuntimeFileDrives, supportsControlledInstanceRuntimeFiles, supportsRepositoryFileContent, supportsRepositoryPathSearch, supportsRepositoryStageHunk } from "../src/control-plane.ts";

test("v0.0.72 instances never enable hunk staging without an explicit capability", () => {
  const features = { repositoryPathSearch: true, repositoryWorktreeMoveToMain: true };
  assert.equal(supportsRepositoryStageHunk({ features }), false);
  assert.equal(supportsRepositoryStageHunk({ features: { ...features, repositoryStageHunk: "true" } }), false);
  assert.equal(supportsRepositoryStageHunk({ features: { ...features, repositoryStageHunk: true, future: true } }), true);
});

test("v0.0.49 capability documents keep basic repository access when raw content is absent", () => {
  const previous = { features: { repositoryPathSearch: true } };
  assert.equal(supportsRepositoryFileContent(previous), false);
  assert.equal(supportsRepositoryPathSearch(previous), true);
  assert.equal(normalizeControlledInstanceCapabilities(previous).features.repositoryFileContent, false);
});

test("raw-file capability is additive and does not coerce malformed or future values", () => {
  assert.equal(supportsRepositoryFileContent({ features: { repositoryFileContent: true, futureFeature: true }, future: {} }), true);
  for (const value of [undefined, null, "true", 1, false]) {
    assert.equal(supportsRepositoryFileContent({ features: { repositoryFileContent: value } }), false);
  }
});

test("runtime files capability is additive and absent on older instances", () => {
  assert.equal(supportsControlledInstanceRuntimeFiles({ features: { repositoryFileContent: true } }), false);
  assert.equal(supportsControlledInstanceRuntimeFiles({ features: { runtimeFiles: true, future: true } }), true);
  assert.equal(normalizeControlledInstanceCapabilities({ features: { runtimeFiles: "true" } }).features.runtimeFiles, false);
});

test("runtime file drives capability is additive and absent on older instances", () => {
  assert.equal(supportsControlledInstanceRuntimeFileDrives({ features: { runtimeFiles: true } }), false);
  assert.equal(supportsControlledInstanceRuntimeFileDrives({ features: { runtimeFileDrives: true, future: true } }), true);
  for (const value of [undefined, null, "true", 1, false]) {
    assert.equal(supportsControlledInstanceRuntimeFileDrives({ features: { runtimeFileDrives: value } }), false);
  }
});
