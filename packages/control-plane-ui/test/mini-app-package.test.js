import assert from "node:assert/strict";
import test from "node:test";
import {
  createMiniAppImportMap,
  miniAppModuleSpecifier,
  materializeMiniAppPackage,
  resolveMiniAppPackagePath,
  rewriteMiniAppCss,
  rewriteMiniAppJavaScriptModules,
} from "../src/apps/control-plane/instance-detail/miniAppPackage.ts";

const encoder = new TextEncoder();

function decodeDataUrl(url) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  assert.ok(match, `Expected a base64 data URL, received ${url.slice(0, 80)}`);
  return { type: match[1], text: Buffer.from(match[2], "base64").toString("utf8") };
}

test("mini-app package paths reject origins and normalize nested references", () => {
  assert.equal(resolveMiniAppPackagePath("./chunks/app.js?x=1", "assets"), "assets/chunks/app.js");
  assert.equal(resolveMiniAppPackagePath("../assets/style.css", "assets"), "assets/style.css");
  assert.equal(resolveMiniAppPackagePath("/assets/style.css", "assets"), "assets/style.css");
  assert.equal(resolveMiniAppPackagePath("https://example.com/app.js", "assets"), "");
  assert.equal(resolveMiniAppPackagePath("//example.com/app.js", "assets"), "");
  assert.equal(resolveMiniAppPackagePath("../../outside.js", "assets"), "");
});

test("mini-app JavaScript rewrites static, re-exported and dynamic package imports", async () => {
  const source = [
    'import { value } from "./chunks/value.js";',
    'export * from "../shared/cycle-a.js";',
    'const lazy = import("./chunks/value.js?version=2");',
    'const remote = import("https://example.com/remote.js");',
    'const bare = import("some-package");',
    'const template = import(`./locales/${language}.js`);',
  ].join("\n");
  const rewritten = await rewriteMiniAppJavaScriptModules(
    source,
    "assets/app.js",
    new Set(["assets/chunks/value.js", "shared/cycle-a.js"]),
  );

  assert.match(rewritten, /from "mini-app-package\/assets\/chunks\/value\.js"/);
  assert.match(rewritten, /from "mini-app-package\/shared\/cycle-a\.js"/);
  assert.match(rewritten, /import\("mini-app-package\/assets\/chunks\/value\.js"\)/);
  assert.match(rewritten, /import\("https:\/\/example\.com\/remote\.js"\)/);
  assert.match(rewritten, /import\("some-package"\)/);
  assert.match(rewritten, /import\(`\.\/locales\/\$\{language\}\.js`\)/);
});

test("mini-app JavaScript supports cyclic modules and rejects missing relative modules", async () => {
  const validPaths = new Set(["assets/a.js", "assets/b.js", "assets/quote's.js"]);
  const first = await rewriteMiniAppJavaScriptModules(
    'import "./b.js"; export const name = "a";',
    "assets/a.js",
    validPaths,
  );
  const second = await rewriteMiniAppJavaScriptModules(
    'import "./a.js"; export const name = "b";',
    "assets/b.js",
    validPaths,
  );
  const escaped = await rewriteMiniAppJavaScriptModules(
    'import "./quote\'s.js";',
    "assets/a.js",
    validPaths,
  );

  assert.match(first, /mini-app-package\/assets\/b\.js/);
  assert.match(second, /mini-app-package\/assets\/a\.js/);
  assert.match(escaped, /mini-app-package\/assets\/quote%27s\.js/);
  await assert.rejects(
    rewriteMiniAppJavaScriptModules('import "./missing.js";', "assets/a.js", validPaths),
    /module import was not found: \.\/missing\.js/,
  );
});

test("mini-app CSS rewrites imports and URLs without changing comments or external references", () => {
  const urls = new Map([
    ["assets/base.css", "blob:base"],
    ["assets/images/logo.png", "blob:logo"],
  ]);
  const css = [
    '@import "./base.css" screen and (min-width: 600px);',
    '@import url("/assets/base.css") layer(theme);',
    '@import "https://example.com/external.css";',
    '/* @import "./ignored.css"; content: url("./ignored.png"); */',
    '.logo { background-image: url("../assets/images/logo.png"); }',
  ].join("\n");
  const rewritten = rewriteMiniAppCss(
    css,
    "assets",
    (path) => urls.get(path),
    (path) => urls.get(path) ?? (path.startsWith("assets/") ? undefined : null),
  );

  assert.match(rewritten, /@import "blob:base" screen and \(min-width: 600px\);/);
  assert.match(rewritten, /@import url\("blob:base"\) layer\(theme\);/);
  assert.match(rewritten, /@import "https:\/\/example\.com\/external\.css";/);
  assert.match(rewritten, /\/\* @import "\.\/ignored\.css"; content: url\("\.\/ignored\.png"\); \*\//);
  assert.match(rewritten, /background-image: url\("blob:logo"\);/);
  assert.doesNotMatch(rewritten, /@import "\.\/base\.css"/);
});

test("mini-app CSS import cycles are removed at the back edge", () => {
  const stack = new Set(["assets/a.css"]);
  const rewritten = rewriteMiniAppCss(
    '@import "./a.css";\n.a { color: red; }',
    "assets",
    () => undefined,
    (path) => stack.has(path) ? null : "blob:b",
  );

  assert.equal(rewritten, '\n.a { color: red; }');
});

test("mini-app import map covers modules, styles, and assets but not HTML entries", () => {
  const files = ["index.html", "assets/app.js", "assets/style.css", "assets/logo.png"].map((path) => ({
    path,
    bytes: encoder.encode(path),
  }));
  const urls = new Map([
    ["assets/app.js", "blob:app"],
    ["assets/style.css", "blob:style"],
    ["assets/logo.png", "blob:logo"],
  ]);
  const importMap = createMiniAppImportMap(files, urls);

  assert.deepEqual(importMap, {
    [miniAppModuleSpecifier("assets/app.js")]: "blob:app",
    [miniAppModuleSpecifier("assets/logo.png")]: "blob:logo",
    [miniAppModuleSpecifier("assets/style.css")]: "blob:style",
  });
  assert.equal(importMap[miniAppModuleSpecifier("index.html")], undefined);
});

test("mini-app package materialization injects a complete module map before package code", async () => {
  const { JSDOM } = await import("jsdom");
  const originalDomParser = globalThis.DOMParser;
  globalThis.DOMParser = new JSDOM("").window.DOMParser;
  try {
    const files = [
      ["index.html", `<!doctype html><html><head><base href="https://example.com/"><meta http-equiv="refresh" content="0;url=https://example.com"><script type="importmap">{"imports":{}}</script></head><body><link rel="stylesheet" href="./styles.css"><img src="./assets/logo.png"><script type="module">import "./chunks/app.js";</script></body></html>`],
      ["chunks/app.js", 'import { value } from "./value.js"; export const lazy = () => import("./lazy.js"); export default value;'],
      ["chunks/value.js", "export const value = 1;"],
      ["chunks/lazy.js", 'import "./loop-a.js"; export default 2;'],
      ["chunks/loop-a.js", 'import "./loop-b.js"; export const a = true;'],
      ["chunks/loop-b.js", 'import "./loop-a.js"; export const b = true;'],
      ["styles.css", '@import "./theme.css" screen; body { background: url("./assets/logo.png"); }'],
      ["theme.css", '@font-face { font-family: Demo; src: url("./assets/font.woff2") format("woff2"); }'],
      ["assets/logo.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
      ["assets/font.woff2", new Uint8Array([0x77, 0x4f, 0x46, 0x32])],
      ["mini-app.json", "{}"],
    ].map(([path, content]) => ({ path, bytes: typeof content === "string" ? encoder.encode(content) : content }));
    const materialized = await materializeMiniAppPackage(files, "index.html");

    const html = decodeDataUrl(materialized.entryUrl).text;
    const document = new JSDOM(html).window.document;
    const importMapScript = document.querySelector('script[type="importmap"]');
    const moduleScript = document.querySelector('script[type="module"]');
    assert.ok(importMapScript);
    assert.ok(moduleScript);
    assert.ok([...document.querySelectorAll("script")].indexOf(importMapScript) < [...document.querySelectorAll("script")].indexOf(moduleScript));
    assert.equal(document.querySelector("base"), null);
    assert.equal(document.querySelector('meta[http-equiv="refresh"]'), null);
    assert.equal(document.querySelectorAll('script[type="importmap"]').length, 1);
    assert.match(moduleScript.textContent, /import "mini-app-package\/chunks\/app\.js"/);

    const importMap = JSON.parse(importMapScript.textContent).imports;
    for (const path of ["chunks/app.js", "chunks/value.js", "chunks/lazy.js", "chunks/loop-a.js", "chunks/loop-b.js", "styles.css"]) {
      assert.match(importMap[miniAppModuleSpecifier(path)], /^data:/);
    }
    const appSource = decodeDataUrl(importMap[miniAppModuleSpecifier("chunks/app.js")]).text;
    assert.match(appSource, /from "mini-app-package\/chunks\/value\.js"/);
    assert.match(appSource, /import\("mini-app-package\/chunks\/lazy\.js"\)/);
    const loopSource = decodeDataUrl(importMap[miniAppModuleSpecifier("chunks/loop-a.js")]).text;
    assert.match(loopSource, /mini-app-package\/chunks\/loop-b\.js/);

    const stylesheet = document.querySelector('link[rel="stylesheet"]');
    assert.match(stylesheet.getAttribute("href"), /^data:text\/css;base64,/);
    const stylesheetSource = decodeDataUrl(stylesheet.getAttribute("href")).text;
    assert.match(stylesheetSource, /@import "data:text\/css;base64,/);
    assert.match(stylesheetSource, /url\("data:image\/png;base64,/);
    const image = document.querySelector("img");
    assert.match(image.getAttribute("src"), /^data:image\/png;base64,/);
    assert.ok([...document.querySelectorAll("[src], [href]")].every((element) => !/^blob:/.test(element.getAttribute("src") || element.getAttribute("href") || "")));
    assert.match(document.querySelector('meta[http-equiv="Content-Security-Policy"]').content, /script-src data:/);
  } finally {
    globalThis.DOMParser = originalDomParser;
  }
});
