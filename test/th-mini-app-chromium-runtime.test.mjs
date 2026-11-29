import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createThMiniAppEntryDocument,
  createThMiniAppEntryDocumentCsp,
} from "../packages/control-plane/src/control-plane/http/th-mini-app-entry-document.ts";

const runtimePath = `/api/th-mini-app-runtime/${"a".repeat(43)}/`;
const entryPath = `${runtimePath}pages/index.html`;
const entryHtml = `<!doctype html><html><head>
<base href="https://example.com/">
<meta http-equiv="refresh" content="0;url=https://example.com/">
<link rel="stylesheet" href="./style.css">
</head><body>
<div id="probe">probe</div><img id="logo" alt="" src="./logo.svg">
<script type="module">
import { value } from "./hello.js";
const lazy = await import("./lazy.js");
const fetched = await fetch("./data.json").then((response) => response.json());
const dynamicPath = "./dyn" + "amic.json";
const dynamic = await fetch(dynamicPath).then((response) => response.json());
const fromLocation = new URL("./location-url.json", location.href);
const fromImportMeta = new URL("./import-url.json", import.meta.url);
const [locationData, importData] = await Promise.all([
  fetch(fromLocation).then((response) => response.json()),
  fetch(fromImportMeta).then((response) => response.json()),
]);
const probe = document.getElementById("probe");
const image = document.getElementById("logo");
const report = () => parent.postMessage({
  type: "th-mini-app-test-result",
  status: \`js=\${value},lazy=\${lazy.value},fetch=\${fetched.value},dynamic=\${dynamic.value},location=\${locationData.value},import=\${importData.value},css=\${getComputedStyle(probe).color},image=\${image.complete && image.naturalWidth > 0},entry=\${location.pathname === ${JSON.stringify(entryPath)}},base=\${!document.querySelector("base") && document.baseURI === location.href}\`,
}, "*");
const reportError = (error) => parent.postMessage({
  type: "th-mini-app-test-result",
  status: \`error=\${String(error && (error.stack || error.message) || error).slice(0, 1000)}\`,
}, "*");
window.addEventListener("error", (event) => reportError(event.error || event.message));
window.addEventListener("unhandledrejection", (event) => reportError(event.reason));
image.addEventListener("load", report, { once: true });
image.addEventListener("error", report, { once: true });
if (image.complete) report();
setTimeout(report, 4000);
</script></body></html>`;

function findChromium() {
  const candidates = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "google-chrome",
    "chromium",
    "chromium-browser",
  ].filter(Boolean);
  return candidates.find((candidate) => {
    if (candidate.includes("/") && !fs.existsSync(candidate)) return false;
    const result = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 5_000 });
    return !result.error && result.status === 0;
  });
}

function runChromium(chromium, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(chromium, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`Chromium timed out. stderr:\n${stderr}`));
    }, 20_000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (status, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });
}

test("server entry shell loads unmodified relative JS, fetch, CSS and images in Chromium", async (t) => {
  const chromium = findChromium();
  if (!chromium) {
    t.skip("Chromium is not installed; set CHROME_BIN to run the runtime test.");
    return;
  }

  const resources = new Map([
    [`${runtimePath}pages/style.css`, { type: "text/css", body: "#probe { color: rgb(12, 34, 56); }" }],
    [`${runtimePath}pages/hello.js`, { type: "text/javascript", body: "export const value = 42;" }],
    [`${runtimePath}pages/lazy.js`, { type: "text/javascript", body: "export const value = 7;" }],
    [`${runtimePath}pages/data.json`, { type: "application/json", body: '{"value":9}' }],
    [`${runtimePath}pages/dynamic.json`, { type: "application/json", body: '{"value":11}' }],
    [`${runtimePath}pages/location-url.json`, { type: "application/json", body: '{"value":13}' }],
    [`${runtimePath}pages/import-url.json`, { type: "application/json", body: '{"value":17}' }],
    [`${runtimePath}pages/logo.svg`, { type: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>' }],
  ]);
  const entryDocument = createThMiniAppEntryDocument(entryHtml);
  let hostHtml = "";
  const server = http.createServer((request, response) => {
    const path = request.url || "/";
    if (path === "/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(hostHtml);
      return;
    }
    if (path === entryPath) {
      response.writeHead(200, {
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
        "content-security-policy": createThMiniAppEntryDocumentCsp(`${origin}${runtimePath}`),
        "content-type": "text/html; charset=utf-8",
        "cross-origin-resource-policy": "cross-origin",
      });
      response.end(entryDocument);
      return;
    }
    const resource = resources.get(path);
    if (!resource) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
      "content-type": `${resource.type}; charset=utf-8`,
      "cross-origin-resource-policy": "cross-origin",
    });
    response.end(resource.body);
  });
  let origin = "";
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-chromium-"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    origin = `http://127.0.0.1:${address.port}`;
    hostHtml = `<!doctype html><html><body><div id="result">pending</div><script>
      const result = document.getElementById("result");
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.src = ${JSON.stringify(`${origin}${entryPath}`)};
      window.addEventListener("message", (event) => {
        if (event.data && event.data.type === "th-mini-app-test-result") result.textContent = event.data.status;
      });
      document.body.append(frame);
      setTimeout(() => { if (result.textContent === "pending") result.textContent = "timeout"; }, 8000);
    </script></body></html>`;

    const result = await runChromium(chromium, [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      `--user-data-dir=${profile}`,
      "--virtual-time-budget=15000",
      "--dump-dom",
      `${origin}/`,
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /id="result">js=42,lazy=7,fetch=9,dynamic=11,location=13,import=17,css=rgb\(12, 34, 56\),image=true,entry=true,base=true</);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
