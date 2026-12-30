import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ThMiniAppDigestSchema,
  type ThMiniAppArtifactFile,
  type ThMiniAppBackendConfig,
  type ThMiniAppManifest,
  type ThMiniAppPermissionMode,
} from "@task-handoff/th-mini-app-protocol";

export type ThMiniAppLoadedBackendPackage = {
  /** Host-private artifact root. Never expose this to an App or public API. */
  root: string;
  digest: string;
  manifestDigest: string;
  manifest: ThMiniAppBackendConfig;
  permissionMode: ThMiniAppPermissionMode;
  toolNames?: readonly string[];
  files: readonly ThMiniAppArtifactFile[];
};

function digestOfBytes(value: Buffer | string) {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function packageDigest(files: readonly ThMiniAppArtifactFile[]) {
  const hash = crypto.createHash("sha256");
  hash.update("task-handoff:th-mini-app-package:v1\0");
  for (const file of files) hash.update(`${file.path}\0${file.sizeBytes}\0${file.digest}\n`);
  return `sha256:${hash.digest("hex")}`;
}

function relative(pathValue: string) {
  return pathValue.split(path.sep).join("/");
}

function inside(root: string, candidate: string) {
  const relativePath = path.relative(root, candidate);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

function walkPackage(root: string) {
  const files: ThMiniAppArtifactFile[] = [];
  const visit = (directory: string) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const packagePath = relative(path.relative(root, absolute));
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new Error(`Backend package contains a symbolic link at ${packagePath}.`);
      if (stat.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (!stat.isFile() || stat.nlink > 1) throw new Error(`Backend package contains a non-regular file at ${packagePath}.`);
      const bytes = fs.readFileSync(absolute);
      files.push({ path: packagePath, sizeBytes: bytes.length, digest: digestOfBytes(bytes) });
    }
  };
  visit(root);
  files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return files;
}

export function loadThMiniAppBackendPackage(input: {
  root: string;
  manifest: ThMiniAppManifest;
  manifestDigest: string;
  expectedDigest?: string;
}): ThMiniAppLoadedBackendPackage {
  const backend = input.manifest.backend;
  if (!backend) throw new Error("The th-mini-app manifest does not declare a backend.");
  const root = fs.realpathSync(input.root);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Backend package root must be a real directory.");
  const files = walkPackage(root);
  const digest = packageDigest(files);
  const manifestDigest = ThMiniAppDigestSchema.parse(input.manifestDigest);
  if (input.expectedDigest !== undefined && digest !== ThMiniAppDigestSchema.parse(input.expectedDigest)) {
    throw new Error("Backend package digest does not match the execution binding.");
  }
  const entry = files.find((file) => file.path === backend.runtime.entry);
  if (!entry) throw new Error(`Backend entry ${backend.runtime.entry} is missing.`);
  for (const dependency of backend.runtime.node?.dependencies || []) {
    const dependencyPath = path.join(root, ...dependency.path.split("/"));
    if (!inside(root, dependencyPath) || !fs.existsSync(dependencyPath)) {
      throw new Error(`Declared Node dependency ${dependency.specifier} is missing from the package.`);
    }
  }
  const toolNames = input.manifest.tools?.filter((tool) => tool.implementation === "backend").map((tool) => tool.name) ?? [];
  return Object.freeze({
    root, digest, manifestDigest, manifest: backend, permissionMode: input.manifest.permissionMode ?? "declarative",
    toolNames: Object.freeze(toolNames), files: Object.freeze(files),
  });
}

export function thMiniAppBackendEntryPath(backend: ThMiniAppLoadedBackendPackage) {
  return path.join(backend.root, ...backend.manifest.runtime.entry.split("/"));
}
