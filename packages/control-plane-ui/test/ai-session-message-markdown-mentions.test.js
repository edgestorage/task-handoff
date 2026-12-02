import assert from "node:assert/strict";
import test from "node:test";
import { renderMarkdown, renderMarkdownWithInlineSlots } from "@task-handoff/web-theme/markdown";

test("only the annotated occurrence gets a slot without splitting Markdown around it", () => {
  const source = "😀 **Read @docs** and @docs";
  const start = source.indexOf("@docs");
  assert.equal(renderMarkdownWithInlineSlots(source, [{ start, end: start + 5 }]),
    '<p>😀 <strong>Read <span data-markdown-inline-slot="0"></span></strong> and @docs</p>\n');
});

test("existing links, raw HTML and code do not gain nested buttons or rewritten URLs", () => {
  for (const source of ["`@docs`", "[see @docs](https://example.invalid)", "[link](@docs)", '<b data-label="@docs">label</b>']) {
    const start = source.indexOf("@docs");
    assert.equal(renderMarkdownWithInlineSlots(source, [{ start, end: start + 5 }]), renderMarkdown(source));
  }
  const source = "`@docs` and @docs";
  assert.equal(renderMarkdownWithInlineSlots(source, [{ start: 1, end: 6 }, { start: 12, end: 17 }]),
    '<p><code>@docs</code> and <span data-markdown-inline-slot="1"></span></p>\n');
});
