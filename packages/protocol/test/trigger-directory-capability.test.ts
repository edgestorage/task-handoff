import assert from "node:assert/strict";
import test from "node:test";
import {
  ControlPlaneInstanceDirectoryCapabilitiesSchema,
  directoryTriggerCapabilities,
  directoryFileCapabilities,
  projectControlPlaneDirectoryCapabilities,
  supportsDirectoryBrowserTunnel,
  supportsDirectoryRepositoryFileContent,
  supportsDirectoryRuntimeFiles,
} from "../src/control-plane-directory.ts";
import { ControlledInstanceFeatureCapabilitiesSchema } from "../src/control-plane.ts";

// Adding a controlled-instance capability requires an explicit decision here:
// expose it in the public directory schema or classify it as internal-only.
// This keeps a new user-visible capability from being silently dropped.
const INTERNAL_ONLY_INSTANCE_CAPABILITIES = new Set([
  "aiSessionHistorySearch",
  "aiSessionNextInputSuggestion",
  "aiSessionNextInputSuggestionModelSelection",
  "aiSessionNextInputSuggestionReasoningEffort",
  "aiSessionPersistenceSettings",
  "aiSessionWorkspaceCheckout",
  "aiSessionWorkspaceSelection",
  "appInstallEnvironment",
  "appRuntime",
  "appVersionSelection",
  "browser",
  "codexManagedSettings",
  "embeddedBrowserChannel",
  "gitCliCredentialBroker",
  "gitCredentialProxy",
  "gui",
  "logs",
  "managedModelEnvironment",
  "modelRelay",
  "nodeAgentConnectionUpdate",
  "privateModelCatalog",
  "repositoryWorktreeMoveToMain",
  "repositoryStageHunk",
  "screenshots",
  "thMiniAppDebug",
  "tty",
]);

test("every controlled-instance capability has an explicit directory exposure decision", () => {
  const directoryCapabilities = new Set(Object.keys(ControlPlaneInstanceDirectoryCapabilitiesSchema.shape));
  const undecided = Object.keys(ControlledInstanceFeatureCapabilitiesSchema.shape)
    .filter((key) => !directoryCapabilities.has(key) && !INTERNAL_ONLY_INSTANCE_CAPABILITIES.has(key));

  assert.deepEqual(undecided, []);
});

test("directory exposes search and drive capabilities independently, absent on v0.0.81", () => {
  const capabilities = { runtimeFiles: true, runtimeFileDrives: true, repositoryPathSearch: true, repositoryFileContent: false };
  assert.deepEqual(directoryFileCapabilities(projectControlPlaneDirectoryCapabilities(capabilities)), capabilities);
  assert.equal(directoryFileCapabilities({ runtimeFileDrives: true }).runtimeFileDrives, false);
  assert.equal(directoryFileCapabilities({ repositoryPathSearch: 'true', runtimeFiles: true }).runtimeFiles, true);
  assert.equal(directoryFileCapabilities({}).repositoryPathSearch, false);
});

test("directory trigger capabilities normalize the additive session trigger projection", () => {
  const capabilities = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
    browserTunnel: true,
    triggers: {
      futureCapability: true,
      sessionPresence: true,
      sessionTriggers: true,
      templates: true,
    },
  });

  const normalized = directoryTriggerCapabilities(capabilities);
  assert.equal(normalized.futureCapability, true);
  assert.deepEqual(normalized, {
    crossInstance: false,
    expiry: false,
    futureCapability: true,
    maxRuns: false,
    memberCatalog: false,
    messageEvents: false,
    revisionedEvents: false,
    script: false,
    scriptRuntime: false,
    sessionBusyPolicy: false,
    sessionPresence: true,
    sessionTriggers: true,
    sourceSession: false,
    templatePropagation: false,
    templates: true,
  });
});

test("missing or malformed directory trigger capabilities only disable session triggers", () => {
  assert.equal(directoryTriggerCapabilities(undefined).sessionTriggers, false);
  assert.equal(directoryTriggerCapabilities({ triggers: { sessionTriggers: "yes" } }).sessionTriggers, false);
  assert.equal(supportsDirectoryBrowserTunnel({ browserTunnel: true, triggers: { sessionTriggers: "yes" } }), true);
});

test("directory capability projection forwards every directory capability automatically", () => {
  const projected = projectControlPlaneDirectoryCapabilities({
    browserTunnel: true,
    triggers: { sessionPresence: true, sessionTriggers: true, templates: true },
  });

  assert.equal(projected.browserTunnel, true);
  assert.equal(projected.triggers?.sessionTriggers, true);
});

test("runtime files follow the instance projection and remain disabled for v0.0.81 directories", () => {
  for (const runtimeFiles of [true, false, undefined, 'true']) {
    const projected = projectControlPlaneDirectoryCapabilities({ browserTunnel: true, runtimeFiles });
    assert.equal(supportsDirectoryRuntimeFiles(projected), runtimeFiles === true);
    assert.equal(supportsDirectoryBrowserTunnel(projected), true);
  }
  assert.equal(supportsDirectoryRuntimeFiles({ aiSessionTimeline: {}, future: true }), false);
});

test("repository content is independent of runtime files and absent on v0.0.81 directories", () => {
  const projected = projectControlPlaneDirectoryCapabilities({ repositoryFileContent: true, runtimeFiles: false });
  assert.equal(supportsDirectoryRepositoryFileContent(projected), true);
  assert.equal(supportsDirectoryRuntimeFiles(projected), false);
  assert.equal(supportsDirectoryRepositoryFileContent({ aiSessionTimeline: {} }), false);
  assert.equal(supportsDirectoryRepositoryFileContent({ repositoryFileContent: 'true' }), false);
  assert.equal(supportsDirectoryRuntimeFiles({ runtimeFiles: true, repositoryFileContent: 'true' }), true);
});
