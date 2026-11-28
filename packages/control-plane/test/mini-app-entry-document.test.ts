import assert from "node:assert/strict";
import test from "node:test";
import { createMiniAppEntryDocument, createMiniAppEntryDocumentCsp } from "../src/control-plane/http/mini-app-entry-document.ts";

test("server entry document removes package navigation overrides without rewriting resources or source", () => {
  const source = [
    '<!doctype html><html><head>',
    '<base href="https://example.com/">',
    '<meta http-equiv="refresh" content="0;url=https://example.com">',
    '<meta http-equiv="Content-Security-Policy" content="default-src *">',
    '<link rel="stylesheet" href="./style.css">',
    '</head><body>',
    '<img src="./logo.svg" srcset="./logo.svg 1x, ./logo@2x.svg 2x">',
    '<script type="module">const encoded = "U2FsdGVkX1+not-a-path"; const path = "./data.json"; import "./app.js";</script>',
    '</body></html>',
  ].join("");
  const rendered = createMiniAppEntryDocument(source, { bridgeScript: "globalThis.__miniAppBridgeLoaded = true;" });

  assert.doesNotMatch(rendered, /<base\b/i);
  assert.doesNotMatch(rendered, /http-equiv="refresh"/i);
  assert.doesNotMatch(rendered, /http-equiv="content-security-policy"/i);
  assert.match(rendered, /__taskHandoffMiniAppNavigationGuard/);
  assert.match(rendered, /__miniAppBridgeLoaded/);
  assert.match(rendered, /href="\.\/style\.css"/);
  assert.match(rendered, /src="\.\/logo\.svg"/);
  assert.match(rendered, /srcset="\.\/logo\.svg 1x, \.\/logo@2x\.svg 2x"/);
  assert.match(rendered, /U2FsdGVkX1\+not-a-path/);
  assert.match(rendered, /import "\.\/app\.js"/);
  assert.ok(rendered.indexOf("__taskHandoffMiniAppNavigationGuard") < rendered.indexOf("__miniAppBridgeLoaded"));
  assert.ok(rendered.indexOf("__miniAppBridgeLoaded") < rendered.indexOf('href="./style.css"'));
});

test("server entry document CSP keeps package resources on the tokenized origin and disables navigation", () => {
  const policy = createMiniAppEntryDocumentCsp("https://control.example/api/mini-app-runtime/token_123/");
  assert.match(policy, /^sandbox allow-scripts/);
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /base-uri 'none'/);
  assert.match(policy, /script-src https:\/\/control\.example\/api\/mini-app-runtime\/token_123\/ data: blob: 'unsafe-inline'/);
  assert.match(policy, /connect-src https:\/\/control\.example\/api\/mini-app-runtime\/token_123\//);
  assert.match(policy, /frame-src 'none'/);
  assert.match(policy, /form-action 'none'/);
});
