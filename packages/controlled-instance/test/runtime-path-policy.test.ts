import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRuntimePathInput } from "../src/web/runtime-path-policy.ts";

test("Windows runtime paths accept POSIX-style drive aliases", () => {
  assert.equal(normalizeRuntimePathInput("/C:/Users/me/backup", "win32"), "C:/Users/me/backup");
  assert.equal(normalizeRuntimePathInput("/c:\\Users\\me\\backup", "win32"), "c:\\Users\\me\\backup");
  assert.equal(normalizeRuntimePathInput("/C:", "win32"), "C:/");
  assert.equal(normalizeRuntimePathInput("D:", "win32"), "D:/");
  assert.equal(normalizeRuntimePathInput("C:\\Users\\me\\backup", "win32"), "C:\\Users\\me\\backup");
  assert.equal(normalizeRuntimePathInput("//server/share", "win32"), "//server/share");
});

test("POSIX runtime paths keep leading-slash directory names unchanged", () => {
  assert.equal(normalizeRuntimePathInput("/C:/Users/me/backup", "linux"), "/C:/Users/me/backup");
  assert.equal(normalizeRuntimePathInput("/Users/me/backup", "darwin"), "/Users/me/backup");
});
