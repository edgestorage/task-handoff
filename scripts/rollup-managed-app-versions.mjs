import path from "node:path";
import { MANAGED_APP_VERSIONS_PATH, resolveManagedAppVersions } from "./managed-app-versions.mjs";

const VIRTUAL_MODULE_ID = "\0task-handoff-managed-app-versions";

export function managedAppVersionsBuildPlugin(environment = process.env, options = {}) {
  const versions = resolveManagedAppVersions(environment, options);
  const versionsPath = path.resolve(options.versionsPath ?? MANAGED_APP_VERSIONS_PATH);
  return {
    name: "task-handoff-managed-app-versions-build",
    resolveId(source, importer) {
      const specifier = source.split(/[?#]/, 1)[0];
      if (!specifier.endsWith(".json")) return null;
      const candidate = importer
        ? path.resolve(path.dirname(importer.split(/[?#]/, 1)[0]), specifier)
        : path.resolve(specifier);
      return candidate === versionsPath ? VIRTUAL_MODULE_ID : null;
    },
    load(id) {
      if (id !== VIRTUAL_MODULE_ID) return null;
      return {
        code: `export default Object.freeze(${JSON.stringify(versions)});\n`,
        map: null,
      };
    },
  };
}
