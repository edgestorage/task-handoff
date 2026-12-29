import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const directory = path.dirname(fileURLToPath(import.meta.url));

function octal(value, width) {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function writeString(buffer, value, offset, width) {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > width) throw new Error(`Tar field is too long: ${value}`);
  bytes.copy(buffer, offset);
}

function tarHeader(entry) {
  const body = entry.body ?? Buffer.alloc(0);
  const header = Buffer.alloc(512, 0);
  writeString(header, entry.path, 0, 100);
  writeString(header, octal(entry.mode ?? (entry.type === "5" ? 0o755 : 0o644), 8), 100, 8);
  writeString(header, octal(0, 8), 108, 8);
  writeString(header, octal(0, 8), 116, 8);
  writeString(header, octal(body.length, 12), 124, 12);
  writeString(header, octal(0, 12), 136, 12);
  header.fill(0x20, 148, 156);
  header[156] = (entry.type ?? "0").charCodeAt(0);
  if (entry.linkPath) writeString(header, entry.linkPath, 157, 100);
  writeString(header, "ustar", 257, 5);
  header[262] = 0;
  writeString(header, "00", 263, 2);
  writeString(header, "task-handoff", 265, 32);
  writeString(header, "task-handoff", 297, 32);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  writeString(header, `${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return header;
}

function tar(entries) {
  const chunks = [];
  for (const entry of entries) {
    const body = entry.body ?? Buffer.alloc(0);
    chunks.push(tarHeader(entry));
    if (body.length > 0) {
      chunks.push(body);
      const remainder = body.length % 512;
      if (remainder !== 0) chunks.push(Buffer.alloc(512 - remainder, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

function gzip(entries) {
  return zlib.gzipSync(tar(entries), { level: 9 });
}

function manifest(overrides = {}) {
  return {
    schemaVersion: 1,
    kind: "th-mini-app",
    miniAppId: "store_fixture",
    version: "1.2.3",
    name: "Store fixture",
    frontend: { entry: "index.html", renderer: "web" },
    backend: {
      runtime: {
        engine: "node",
        abiVersion: 1,
        entry: "index.js",
        node: { versionRange: ">=24.0.0 <25", dependencies: [] },
      },
      methods: [],
    },
    ...overrides,
  };
}

const html = Buffer.from("<!doctype html><div id=\"app\">Store fixture</div>");
const javascript = Buffer.from("export const methods = {};\n");

function packageEntries({ manifestValue = manifest(), backend = true, extra = [] } = {}) {
  return [
    { path: "./", type: "5" },
    { path: "th-mini-app.json", body: Buffer.from(JSON.stringify(manifestValue)) },
    { path: "frontend/", type: "5" },
    { path: "frontend/index.html", body: html },
    ...(backend
      ? [
          { path: "backend/", type: "5" },
          { path: "backend/index.js", body: javascript },
        ]
      : []),
    ...extra,
  ];
}

function writeFixture(file, bytes) {
  fs.writeFileSync(path.join(directory, file), bytes);
}

writeFixture("valid-package.tar.gz", gzip(packageEntries()));
writeFixture("valid-frontend-only.tar.gz", gzip(packageEntries({
  manifestValue: manifest({ backend: undefined }),
  backend: false,
})));
writeFixture("valid-trimmed-identity.tar.gz", gzip(packageEntries({
  manifestValue: manifest({
    miniAppId: "  store_fixture  ",
    version: "1.2.3-rc.1+build.5",
    backend: undefined,
  }),
  backend: false,
})));
writeFixture("path-traversal.tar.gz", gzip(packageEntries({
  extra: [{ path: "../evil.txt", body: Buffer.from("escape") }],
})));
writeFixture("absolute-path.tar.gz", gzip(packageEntries({
  extra: [{ path: "/frontend/index.html", body: Buffer.from("absolute") }],
})));
writeFixture("backslash-path.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend\\index.html", body: Buffer.from("backslash") }],
})));
writeFixture("symlink.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend/link.html", type: "2", linkPath: "frontend/index.html" }],
})));
writeFixture("hardlink.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend/hard.html", type: "1", linkPath: "frontend/index.html" }],
})));
writeFixture("fifo.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend/pipe", type: "6" }],
})));
writeFixture("duplicate-path.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend/index.html", body: html }],
})));
writeFixture("case-duplicate-path.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend/INDEX.HTML", body: html }],
})));
writeFixture("file-as-directory.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend", body: Buffer.from("not a directory") }],
})));
writeFixture("missing-manifest.tar.gz", gzip([
  { path: "frontend/index.html", body: html },
]));
writeFixture("missing-mini-app-id.tar.gz", gzip(packageEntries({
  manifestValue: manifest({ miniAppId: undefined }),
  backend: false,
})));
writeFixture("empty-mini-app-id.tar.gz", gzip(packageEntries({
  manifestValue: manifest({ miniAppId: "   " }),
  backend: false,
})));
writeFixture("missing-version.tar.gz", gzip(packageEntries({
  manifestValue: manifest({ version: undefined }),
  backend: false,
})));
writeFixture("invalid-version.tar.gz", gzip(packageEntries({
  manifestValue: manifest({ version: "01.2.3" }),
  backend: false,
})));
writeFixture("plain-tar.tar.gz", tar(packageEntries({ backend: false })));
writeFixture("file-too-large.tar.gz", gzip(packageEntries({
  extra: [{ path: "frontend/large.txt", body: Buffer.alloc(2048, 0x61) }],
})));
writeFixture("package-too-large.tar.gz", gzip(packageEntries()));
writeFixture("too-many-files.tar.gz", gzip(packageEntries()));

const cases = {
  valid: [
    { file: "valid-package.tar.gz", name: "Store fixture", hasBackend: true },
    { file: "valid-frontend-only.tar.gz", name: "Store fixture", hasBackend: false },
    {
      file: "valid-trimmed-identity.tar.gz",
      name: "Store fixture",
      miniAppId: "store_fixture",
      version: "1.2.3-rc.1+build.5",
      hasBackend: false,
    },
  ],
  errors: [
    { file: "path-traversal.tar.gz", code: "unsafe_path" },
    { file: "absolute-path.tar.gz", code: "unsafe_path" },
    { file: "backslash-path.tar.gz", code: "unsafe_path" },
    { file: "symlink.tar.gz", code: "symlink" },
    { file: "hardlink.tar.gz", code: "symlink" },
    { file: "fifo.tar.gz", code: "non_regular_file" },
    { file: "duplicate-path.tar.gz", code: "invalid_package" },
    { file: "case-duplicate-path.tar.gz", code: "invalid_package" },
    { file: "file-as-directory.tar.gz", code: "invalid_package" },
    { file: "missing-manifest.tar.gz", code: "invalid_manifest" },
    { file: "missing-mini-app-id.tar.gz", code: "invalid_manifest" },
    { file: "empty-mini-app-id.tar.gz", code: "invalid_manifest" },
    { file: "missing-version.tar.gz", code: "invalid_manifest" },
    { file: "invalid-version.tar.gz", code: "invalid_manifest" },
    { file: "plain-tar.tar.gz", code: "invalid_package" },
    { file: "file-too-large.tar.gz", code: "file_too_large", limits: { maxFileBytes: 1024 } },
    { file: "package-too-large.tar.gz", code: "package_too_large", limits: { maxTotalBytes: 100 } },
    { file: "too-many-files.tar.gz", code: "too_many_files", limits: { maxFiles: 2 } },
  ],
  mismatches: [
    { file: "valid-package.tar.gz", digestOverride: `sha256:${"0".repeat(64)}`, sizeAdjustment: 0, code: "invalid_package" },
    { file: "valid-package.tar.gz", sizeAdjustment: -1, code: "invalid_package" },
    { file: "valid-package.tar.gz", sizeAdjustment: 1, code: "invalid_package" },
  ],
};

writeFixture("cases.json", `${JSON.stringify(cases, null, 2)}\n`);
