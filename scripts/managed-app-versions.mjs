import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const MANAGED_APP_VERSIONS_PATH = path.join(root, "shared", "managed-app-versions.json");
export const MANAGED_APP_VERSION_ENV = Object.freeze({
  thctl: "TASK_HANDOFF_THCTL_MANAGED_VERSION",
});

const MANAGED_APP_NAMES = Object.freeze(Object.keys(MANAGED_APP_VERSION_ENV));
const EXACT_SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;

function managedAppVersionError(message) {
  return Object.assign(new Error(message), { code: "INVALID_MANAGED_APP_VERSION" });
}

export function assertExactSemver(value, label) {
  if (typeof value !== "string" || !EXACT_SEMVER_PATTERN.test(value)) {
    throw managedAppVersionError(`${label} must be an exact semantic version, got ${JSON.stringify(value)}.`);
  }
  return value;
}

export function parseManagedAppVersions(source, sourceName = "managed app versions") {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw managedAppVersionError(`${sourceName} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw managedAppVersionError(`${sourceName} must be a JSON object.`);
  }
  for (const name of Object.keys(parsed)) {
    if (!Object.hasOwn(MANAGED_APP_VERSION_ENV, name)) {
      throw managedAppVersionError(`${sourceName} contains unsupported managed app ${JSON.stringify(name)}.`);
    }
  }
  return Object.freeze(Object.fromEntries(MANAGED_APP_NAMES.map((name) => {
    if (!(name in parsed)) {
      throw managedAppVersionError(`${sourceName} is missing required managed app ${JSON.stringify(name)}.`);
    }
    return [name, assertExactSemver(parsed[name], `${sourceName} ${name}`)];
  })));
}

export function readManagedAppVersions(filePath = MANAGED_APP_VERSIONS_PATH) {
  let source;
  try {
    source = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw managedAppVersionError(`Unable to read managed app versions from ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseManagedAppVersions(source, path.relative(root, filePath) || filePath);
}

function configuredEnvironmentValue(environment, name) {
  const raw = environment?.[name];
  if (raw === undefined || raw === null) return undefined;
  const value = String(raw).trim();
  return value || undefined;
}

export function resolveManagedAppVersions(environment = process.env, options = {}) {
  const fallback = readManagedAppVersions(options.versionsPath ?? MANAGED_APP_VERSIONS_PATH);
  return Object.freeze(Object.fromEntries(MANAGED_APP_NAMES.map((name) => {
    const overrideName = MANAGED_APP_VERSION_ENV[name];
    const override = configuredEnvironmentValue(environment, overrideName);
    if (override) return [name, assertExactSemver(override, overrideName)];
    return [name, fallback[name]];
  })));
}

export function assertManagedAppVersionsMatch(versions, expected, label = "expected version") {
  const validatedExpected = assertExactSemver(expected, label);
  for (const [name, version] of Object.entries(versions)) {
    if (version !== validatedExpected) {
      throw managedAppVersionError(`Managed app ${name} version ${version} does not match ${label} ${validatedExpected}.`);
    }
  }
}
