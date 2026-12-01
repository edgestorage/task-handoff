const assert = require("node:assert/strict");
const test = require("node:test");

const { normalizeDesktopLocalPath } = require("../src/desktop-local-path.cjs");

test("Windows local paths support POSIX-style drive prefixes", () => {
  assert.equal(normalizeDesktopLocalPath("/c:/asdfad/", "win32"), "c:\\asdfad\\");
  assert.equal(normalizeDesktopLocalPath("/C:/asdfad/file.md", "win32"), "C:\\asdfad\\file.md");
  assert.equal(normalizeDesktopLocalPath("/c:", "win32"), "c:\\");
});

test("Windows local paths preserve native drive and UNC forms", () => {
  assert.equal(normalizeDesktopLocalPath("C:/asdfad/file.md", "win32"), "C:\\asdfad\\file.md");
  assert.equal(normalizeDesktopLocalPath("C:\\asdfad\\file.md", "win32"), "C:\\asdfad\\file.md");
  assert.equal(normalizeDesktopLocalPath("//server/share/file.md", "win32"), "\\\\server\\share\\file.md");
});

test("POSIX local paths stay unchanged on non-Windows platforms", () => {
  assert.equal(normalizeDesktopLocalPath("/c:/asdfad/", "darwin"), "/c:/asdfad/");
  assert.equal(normalizeDesktopLocalPath(" /Users/me/project/file.md ", "linux"), "/Users/me/project/file.md");
});
