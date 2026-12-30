import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { storyDocumentListLimit, storyDocumentPreviewKind, visibleStoryTreeDocuments } from "@task-handoff/control-plane-client";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const storyView = fs.readFileSync(path.join(root, "src/apps/control-plane/story/StoryView.vue"), "utf8");

test("Story tree shows only the latest five documents in their canonical order", () => {
  const documents = ["one", "two", "three", "four", "five", "six", "seven"];

  assert.equal(storyDocumentListLimit({}), 5);
  assert.deepEqual(visibleStoryTreeDocuments({ documents }), ["three", "four", "five", "six", "seven"]);
  assert.equal(visibleStoryTreeDocuments({ documents }, 5), documents);
});

test("Story tree uses the saved limit even after expanding at a previous limit", () => {
  const documents = [1, 2, 3, 4, 5, 6, 7];
  const story = { documents, maxVisibleDocuments: 2 };
  assert.deepEqual(visibleStoryTreeDocuments(story, 5), [6, 7]);
  assert.equal(visibleStoryTreeDocuments(story, storyDocumentListLimit(story)), documents);
  assert.deepEqual(visibleStoryTreeDocuments({ documents, maxVisibleDocuments: 6 }), [2, 3, 4, 5, 6, 7]);
});

test("Story tree does not truncate document lists at or below the limit", () => {
  const documents = ["one", "two", "three", "four", "five"];

  assert.equal(visibleStoryTreeDocuments({ documents }), documents);
  assert.equal(visibleStoryTreeDocuments({ documents, maxVisibleDocuments: 10 }), documents);
});

test("Story tree exposes an inline control that expands truncated documents", () => {
  assert.match(storyView, /v-for="document in treeDocumentsFor\(story\)"/);
  assert.match(storyView, /v-if="hasMoreTreeDocuments\(story\)"[^>]*@click="showAllTreeDocuments\(story\)"/);
  assert.match(storyView, /t\("stories\.moreDocuments"\)/);
});

test("Story previews only send .md files to Markdown and preserve other text literally", () => {
  assert.equal(storyDocumentPreviewKind("docs/README.MD"), "markdown");
  assert.equal(storyDocumentPreviewKind("report.htm"), "html");
  assert.equal(storyDocumentPreviewKind("report.HTML"), "html");
  assert.equal(storyDocumentPreviewKind("report.md.json"), "json");
  for (const path of ["report.md.txt", "report.mdx", "report.markdown", "docs.md/README", "md", "report.html.txt"]) {
    assert.equal(storyDocumentPreviewKind(path), "text", path);
  }
  assert.match(storyView, /<AiSessionStreamingMarkdown\s+v-if="documentPreviewKind === 'markdown'"/);
  assert.match(storyView, /<RepositoryDocumentPreview v-else-if="documentPreviewKind === 'html'"/);
  assert.match(storyView, /<pre v-else[^>]*>{{ previewText }}<\/pre>/);
});

test("document previews reload only when the selected document identity changes", () => {
  assert.match(storyView, /watch\(documentPreviewKey, async \(documentKey, _previousDocumentKey, onCleanup\) => \{/);
  assert.match(storyView, /onCleanup\(\(\) => \{[\s\S]*controller\.abort\(\);/);
  assert.doesNotMatch(storyView, /watch\(selectedResource, async \(resource\)/);
});
