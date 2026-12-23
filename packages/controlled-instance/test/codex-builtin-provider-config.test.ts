import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import TOML from "@iarna/toml";
import { applyManagedCodexModelConfig, codexProviderId } from "../src/web/codex-model-config.ts";

function makeCodexHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-builtin-config-"));
  const codexHome = path.join(root, ".codex");
  fs.mkdirSync(codexHome, { recursive: true });
  return { root, codexHome, configPath: path.join(codexHome, "config.toml"), authPath: path.join(codexHome, "auth.json") };
}

const directCatalog = {
  protocolVersion: "2026-08-27",
  instanceId: "inst_codex_builtin",
  entities: [{
    id: "mdl_primary",
    endpoint: "https://models.example/v1",
    key: "custom-provider-secret",
    protocols: ["openai-responses"],
    modelNames: [{ name: "gpt-5.6", order: 100 }],
  }],
  updatedAt: "2026-12-22T00:00:00.000Z",
};

test("official Codex mode converges an empty home and ignores legacy API-key routing", () => {
  const { codexHome, configPath, authPath } = makeCodexHome();
  const environment = {
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    CODEX_HOME: codexHome,
    TASK_HANDOFF_CODEX_MODEL: "legacy-model",
    TASK_HANDOFF_CODEX_BASE_URL: "https://legacy.example/v1",
    OPENAI_API_KEY: "must-not-be-written",
  };
  const result = applyManagedCodexModelConfig(environment, undefined, undefined, { codexBuiltinProviderEnabled: true });
  const config = TOML.parse(fs.readFileSync(configPath, "utf8")) as Record<string, any>;

  assert.equal(result.applied, true);
  assert.equal(result.model, undefined);
  assert.equal(result.modelProvider, "openai");
  if (process.platform !== "win32") assert.equal(fs.statSync(codexHome).mode & 0o777, 0o700);
  assert.equal(config.model_provider, "openai");
  assert.equal(config.cli_auth_credentials_store, "file");
  assert.equal(config.model, undefined);
  assert.equal(config.openai_base_url, undefined);
  assert.equal(fs.existsSync(authPath), false);
  assert.equal(applyManagedCodexModelConfig(environment, undefined, undefined, { codexBuiltinProviderEnabled: true }).applied, false);
});

test("managed Codex config backups never copy authentication material", () => {
  const { codexHome, configPath, authPath } = makeCodexHome();
  const authMarker = "invalid-auth-marker";
  const authContents = JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: authMarker } });
  fs.writeFileSync(configPath, 'model = "old-model"\n');
  fs.writeFileSync(authPath, authContents, { mode: 0o600 });

  const result = applyManagedCodexModelConfig({
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    CODEX_HOME: codexHome,
  }, undefined, undefined, { codexBuiltinProviderEnabled: true });

  assert.equal(result.applied, true);
  assert.ok(result.backupPath);
  assert.match(path.basename(result.backupPath), /^config\.toml\.bak\./);
  assert.equal(fs.readFileSync(result.backupPath, "utf8").includes(authMarker), false);
  assert.equal(fs.readdirSync(codexHome).some((name) => name.startsWith("auth.json.bak.")), false);
  assert.equal(fs.readFileSync(authPath, "utf8"), authContents);
});

test("official Codex mode removes managed legacy routes while preserving custom providers", () => {
  const { codexHome, configPath } = makeCodexHome();
  const oldProvider = codexProviderId("mdl_old");
  const currentProvider = codexProviderId("mdl_primary");
  fs.writeFileSync(configPath, [
    'model = "old-model"',
    `model_provider = "${oldProvider}"`,
    'openai_base_url = "https://old.example/v1"',
    'cli_auth_credentials_store = "file"',
    '[features]',
    'hooks = true',
    '[model_providers.user_custom]',
    'base_url = "https://user.example/v1"',
    `[model_providers.${oldProvider}]`,
    'base_url = "https://old.example/v1"',
    '',
  ].join("\n"));

  const result = applyManagedCodexModelConfig({
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    CODEX_HOME: codexHome,
  }, directCatalog as any, undefined, { codexBuiltinProviderEnabled: true });
  const config = TOML.parse(fs.readFileSync(configPath, "utf8")) as Record<string, any>;

  assert.equal(result.model, "gpt-5.6");
  assert.equal(result.modelProvider, currentProvider);
  assert.equal(config.model, undefined);
  assert.equal(config.model_provider, "openai");
  assert.equal(config.cli_auth_credentials_store, "file");
  assert.equal(config.openai_base_url, undefined);
  assert.equal(config.features.hooks, true);
  assert.deepEqual(Object.keys(config.model_providers).sort(), ["user_custom", currentProvider].sort());
  assert.equal(config.model_providers[currentProvider].base_url, "https://models.example/v1");
  assert.equal(result.providerEnvironment?.[config.model_providers[currentProvider].env_key], "custom-provider-secret");
  assert.equal(fs.existsSync(path.join(codexHome, "auth.json")), false);
});

test("official Codex mode preserves unknown endpoints and non-file credential policy for runtime refusal", () => {
  const { codexHome, configPath } = makeCodexHome();
  fs.writeFileSync(configPath, [
    'openai_base_url = "https://unknown.example/v1"',
    'chatgpt_base_url = "https://unknown-chat.example/v1"',
    'cli_auth_credentials_store = "keyring"',
    '',
  ].join("\n"));

  applyManagedCodexModelConfig({
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    CODEX_HOME: codexHome,
  }, undefined, undefined, { codexBuiltinProviderEnabled: true });
  const config = TOML.parse(fs.readFileSync(configPath, "utf8")) as Record<string, any>;

  assert.equal(config.model_provider, "openai");
  assert.equal(config.openai_base_url, "https://unknown.example/v1");
  assert.equal(config.chatgpt_base_url, "https://unknown-chat.example/v1");
  assert.equal(config.cli_auth_credentials_store, "keyring");
});

test("official Codex mode clears managed providers when the custom catalog becomes empty", () => {
  const { codexHome, configPath, authPath } = makeCodexHome();
  fs.writeFileSync(configPath, [
    '[model_providers.user_custom]',
    'base_url = "https://user.example/v1"',
    '',
  ].join("\n"));

  applyManagedCodexModelConfig({
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    CODEX_HOME: codexHome,
  }, directCatalog as any, undefined, { codexBuiltinProviderEnabled: true });
  const withCatalog = TOML.parse(fs.readFileSync(configPath, "utf8")) as Record<string, any>;
  assert.ok(withCatalog.model_providers[codexProviderId("mdl_primary")]);

  applyManagedCodexModelConfig({
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    CODEX_HOME: codexHome,
  }, { ...directCatalog, entities: [] } as any, undefined, { codexBuiltinProviderEnabled: true });
  const cleared = TOML.parse(fs.readFileSync(configPath, "utf8")) as Record<string, any>;

  assert.equal(cleared.model_provider, "openai");
  assert.equal(cleared.model, undefined);
  assert.deepEqual(Object.keys(cleared.model_providers), ["user_custom"]);
  assert.equal(cleared.model_providers.user_custom.base_url, "https://user.example/v1");
  assert.equal(fs.existsSync(authPath), false);
});

test("legacy no-catalog Codex mode does not overwrite existing OAuth material", () => {
  const { codexHome, configPath, authPath } = makeCodexHome();
  const configContents = 'model = "user-model"\nmodel_provider = "user-provider"\n';
  const authContents = `${JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "invalid-marker" } }, null, 2)}\n`;
  fs.writeFileSync(configPath, configContents);
  fs.writeFileSync(authPath, authContents);

  const result = applyManagedCodexModelConfig({
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    CODEX_HOME: codexHome,
    TASK_HANDOFF_CODEX_MODEL: "legacy-managed-model",
    TASK_HANDOFF_CODEX_BASE_URL: "https://legacy.example/v1",
    OPENAI_API_KEY: "legacy-managed-key",
  });

  assert.deepEqual(result, { applied: false });
  assert.equal(fs.readFileSync(configPath, "utf8"), configContents);
  assert.equal(fs.readFileSync(authPath, "utf8"), authContents);
});
