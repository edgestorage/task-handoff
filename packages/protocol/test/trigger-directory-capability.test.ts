import assert from "node:assert/strict";
import test from "node:test";
import {
  ControlPlaneInstanceDirectoryCapabilitiesSchema,
  directoryTriggerCapabilities,
  projectControlPlaneDirectoryCapabilities,
  supportsDirectoryBrowserTunnel,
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
  "repositoryFileContent",
  "repositoryPathSearch",
  "repositoryWorktreeMoveToMain",
  "repositoryStageHunk",
  "runtimeFileDrives",
  "runtimeFiles",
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
