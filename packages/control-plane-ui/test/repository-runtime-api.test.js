import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as controlPlaneClient from "@task-handoff/control-plane-client";

const source = fs.readFileSync(new URL("../src/api/repository.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function loadRepositoryApi(overrides) {
  const exports = {};
  const request = () => {
    throw new Error("Unexpected requestUrlEnvelope call");
  };
  const require = (key) => {
    if (key === "vue") return { computed: (getter) => ({ value: getter() }), toValue: (value) => (typeof value === "function" ? value() : value) };
    if (key === "@tanstack/vue-query") return { useQuery: () => ({}) };
    if (key === "@task-handoff/protocol/repository") return {};
    if (key === "@task-handoff/protocol/response-validation") return { safeParseResponse: () => ({ success: false }) };
    if (key === "@task-handoff/control-plane-client") {
      return { ...controlPlaneClient, createControlPlaneClient: () => ({ repository: {} }) };
    }
    if (key === "./client") {
      return {
        deleteUrlData: request,
        getUrlData: request,
        getUrlHeaders: request,
        postUrlData: request,
        putUrlData: request,
        requestUrlEnvelope: request,
        ...overrides,
      };
    }
    throw new Error(`Unexpected import: ${key}`);
  };
  new Function("require", "exports", compiled)(require, exports);
  return exports;
}

test("runtime file API normalizes Windows paths on directory, search, drive and mutation responses", async () => {
  const snapshotId = "snapshot_000000001";
  const version = "version_000000001";
  const root = "C:\\Users\\CDS-DN-943\\work";
  const appData = `${root}\\AppData`;
  const file = { path: `${appData}\\note.md`, content: "note", byteLength: 4, version, mode: { executable: false } };
  const requests = [];
  const api = loadRepositoryApi({
    async getUrlData(url) {
      requests.push(["get", url]);
      if (url.includes("/directories?")) {
        return {
          path: appData,
          snapshotId,
          entries: [{ name: "Local", path: `${appData}\\Local`, kind: "directory", traversable: true, editable: false }],
        };
      }
      if (url.endsWith("/drives")) return { drives: [{ name: "C:", path: "C:\\" }] };
      if (url.includes("/files/search?")) return { entries: [{ name: "note.md", path: file.path, kind: "file" }], truncated: false };
      if (url.includes("/files?")) return file;
      throw new Error(`Unexpected URL: ${url}`);
    },
    async postUrlData(url) {
      requests.push(["post", url]);
      if (url.endsWith("/files/rename")) return { file: { ...file, path: `${root}\\renamed.md` }, snapshotId };
      return { file, snapshotId };
    },
    async putUrlData(url) {
      requests.push(["put", url]);
      return { file, snapshotId };
    },
    async deleteUrlData(url) {
      requests.push(["delete", url]);
      return { snapshotId };
    },
  });
  const target = { instanceId: "instance", sessionId: "session", sessionKind: "ai-session" };

  const directory = await api.getRuntimeFileDirectory(target, "C:/Users/CDS-DN-943/work");
  assert.equal(directory.path, "C:/Users/CDS-DN-943/work/AppData");
  assert.equal(directory.entries[0].path, "C:/Users/CDS-DN-943/work/AppData/Local");

  const drives = await api.getRuntimeFileDrives(target);
  assert.equal(drives.drives[0].path, "C:/");

  const content = await api.getRuntimeFile(target, "C:/Users/CDS-DN-943/work/AppData/note.md");
  assert.equal(content.path, "C:/Users/CDS-DN-943/work/AppData/note.md");

  const search = await api.searchRuntimeFiles(target, "C:/Users/CDS-DN-943/work", "note");
  assert.equal(search.entries[0].path, "C:/Users/CDS-DN-943/work/AppData/note.md");

  const created = await api.createRuntimeFile(target, {
    path: "C:/Users/CDS-DN-943/work/new.md",
    content: "",
    expectedSnapshotId: snapshotId,
  });
  assert.equal(created.file?.path, "C:/Users/CDS-DN-943/work/AppData/note.md");

  const written = await api.writeRuntimeFile(target, {
    path: content.path,
    content: "next",
    expectedVersion: version,
    expectedSnapshotId: snapshotId,
  });
  assert.equal(written.file?.path, content.path);

  const renamed = await api.renameRuntimeFile(target, {
    path: content.path,
    destination: "C:/Users/CDS-DN-943/work/renamed.md",
    expectedVersion: version,
    expectedSnapshotId: snapshotId,
  });
  assert.equal(renamed.file?.path, "C:/Users/CDS-DN-943/work/renamed.md");

  const deleted = await api.deleteRuntimeFile(target, {
    path: content.path,
    expectedVersion: version,
    expectedSnapshotId: snapshotId,
    confirm: true,
  });
  assert.deepEqual(deleted, { snapshotId });
  assert.equal(requests.length, 8);
});
