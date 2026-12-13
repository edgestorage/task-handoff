import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import test from "node:test";
import { effectScope, watch } from "vue";
import { appendRepositoryInput, canAttachRuntimeFile, createRepositoryComposer, runtimeAttachment } from "../src/apps/control-plane/repositoryComposer.ts";
import { loadAiSessionAttachmentDraft, persistAiSessionAttachmentDraft, restoreAiSessionAttachmentDraft, serializeAiSessionAttachmentDraft, useAiSessionAttachmentDraft } from "../src/apps/control-plane/useAiSessionAttachmentDraft.ts";

const target = { instanceId: "instance-a", sessionId: "session" };
const current = { ...target, cwd: "/project", busy: false, text: "existing @mention  ", attachments: [] };
const path = "/project/notes.md";
const attachment = runtimeAttachment({ path, name: "notes.md", size: 42 });

test("inserting a path preserves draft offsets and adding an attachment leaves the text unchanged", () => {
  assert.deepEqual(appendRepositoryInput({ ...target, path }, current), { text: `${current.text}\n${path}` });
  const existing = { id: "pasted", source: { type: "inline" } };
  const result = appendRepositoryInput({ ...target, path, attachment }, { ...current, attachments: [existing] });
  assert.deepEqual(result, { attachments: [existing, attachment] });
  assert.deepEqual(attachment.source, { type: "runtime-path", path });
  assert.equal(appendRepositoryInput({ ...target, path, attachment }, { ...current, ...result }).error, "repository.fileManager.alreadyAttached");
  assert.equal(appendRepositoryInput({ ...target, path, attachment }, { ...current, attachments: Array(6).fill(existing) }).error, "sessions.composer.tooManyAttachments");
});

test("only the matching, idle session can accept the handoff", () => {
  for (const override of [{ sessionId: "another" }, { instanceId: "instance-b" }, { busy: true }, { cwd: "/other" }]) {
    const result = appendRepositoryInput({ ...target, path, attachment }, { ...current, ...override });
    assert.ok(result.error);
    assert.equal(result.attachments, undefined);
  }
  assert.equal(canAttachRuntimeFile("/project", "/project-other/file"), false);
  assert.equal(canAttachRuntimeFile("/project", "/project/../outside"), false);
  assert.equal(canAttachRuntimeFile("/", "/project/a"), true);
  assert.equal(canAttachRuntimeFile("C:\\work", "C:\\work\\file"), true);
  assert.equal(canAttachRuntimeFile("C:\\work", "D:\\work\\file"), false);
  assert.equal(runtimeAttachment({ path, name: "empty", size: 0 }), undefined);
});

test("runtime image drafts retain their path and kind, not temporary preview URLs", () => {
  const image = runtimeAttachment({ path: "C:\\work\\photo.JPG", name: "photo.JPG", size: 1234 }, "/preview");
  assert.equal(image.mime, "image/jpeg");
  assert.equal(image.previewUrl, "/preview");
  const [restored] = restoreAiSessionAttachmentDraft(serializeAiSessionAttachmentDraft([image]));
  assert.equal(restored.kind, "image");
  assert.deepEqual(restored.source, image.source);
  assert.equal(restored.previewUrl, undefined);
});

test("repository attachments append after asynchronous IndexedDB restoration and persist together", async (context) => {
  const scope = effectScope();
  context.after(() => scope.stop());
  const existing = runtimeAttachment({ path: "/project/original.txt", name: "original.txt", size: 5 });
  await persistAiSessionAttachmentDraft(target.sessionId, [existing]);
  let ready;
  const attachments = scope.run(() => useAiSessionAttachmentDraft(target.sessionId, { onRestore: (promise) => { ready = promise; } }));
  await ready;
  assert.deepEqual(attachments.value, [existing]);
  const result = appendRepositoryInput({ ...target, path, attachment }, { ...current, attachments: attachments.value });
  attachments.value = result.attachments;
  assert.deepEqual(await loadAiSessionAttachmentDraft(target.sessionId), [existing, attachment]);
});

test("workbench routes a single handoff after selection and cancels outstanding requests on disposal", async () => {
  const scope = effectScope();
  const calls = [];
  const bridge = scope.run(() => createRepositoryComposer(() => current, async (...args) => { calls.push(args); }));
  const delivered = bridge.deliver({ ...target, path, attachment });
  await new Promise((resolve) => {
    const stop = watch(bridge.pending, (request) => {
      assert.equal(request.path, path);
      assert.deepEqual(calls, [[target.instanceId, target.sessionId]]);
      stop();
      request.finish();
      resolve();
    });
  });
  assert.equal(await delivered, undefined);
  assert.equal(bridge.pending.value, undefined);
  const cancelled = bridge.deliver({ ...target, path });
  await new Promise(setImmediate);
  assert.equal(await bridge.deliver({ ...target, path }), "repository.fileManager.composerBusy");
  scope.stop();
  assert.equal(await cancelled, "sessions.composer.aiSessionUnavailable");
});
