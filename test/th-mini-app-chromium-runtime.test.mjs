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

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPageTarget(port, origin) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => undefined);
    if (response?.ok) {
      const targets = await response.json();
      const target = targets.find((candidate) => candidate.type === "page" && String(candidate.url).startsWith(origin));
      if (target?.webSocketDebuggerUrl) return target;
    }
    await delay(100);
  }
  throw new Error("Chromium did not expose the test page through the DevTools protocol.");
}

async function connectCdp(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("Chromium DevTools WebSocket failed to open.")), { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message || "Chromium DevTools request failed."));
    else request.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) request.reject(new Error("Chromium DevTools connection closed."));
    pending.clear();
  });
  return {
    send(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      socket.close();
    },
  };
}

async function launchChromium(chromium, url, profile) {
  const child = spawn(chromium, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--remote-allow-origins=*",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    url,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  let processError;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.on("error", (error) => {
    processError = error;
  });
  const close = async () => {
    child.kill("SIGKILL");
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => child.once("close", resolve));
    }
  };
  try {
    const activePortPath = path.join(profile, "DevToolsActivePort");
    const deadline = Date.now() + 30_000;
    let port;
    while (Date.now() < deadline) {
      if (processError) throw processError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Chromium exited before exposing a DevTools endpoint. code=${child.exitCode} signal=${child.signalCode}\n${stderr}`);
      }
      try {
        const [portLine] = fs.readFileSync(activePortPath, "utf8").trim().split(/\r?\n/);
        const parsed = Number(portLine);
        if (Number.isInteger(parsed) && parsed > 0) {
          port = parsed;
          break;
        }
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      await delay(100);
    }
    if (!port) throw new Error(`Chromium did not expose a DevTools endpoint within 30 seconds.\n${stderr}`);
    const target = await waitForPageTarget(port, new URL(url).origin);
    const cdp = await connectCdp(target.webSocketDebuggerUrl);
    return { cdp, close: async () => { cdp.close(); await close(); }, stderr: () => stderr };
  } catch (error) {
    await close();
    throw error;
  }
}

async function waitForChromiumResult(cdp, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastValue = "";
  let lastError;
  while (Date.now() < deadline) {
    try {
      const evaluated = await cdp.send("Runtime.evaluate", {
        expression: 'document.getElementById("result")?.textContent ?? ""',
        returnByValue: true,
      });
      const value = evaluated?.result?.value;
      if (typeof value === "string") {
        lastValue = value;
        if (value.startsWith("js=")) return value;
        if (value.startsWith("error=")) throw new Error(value);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("error=")) throw error;
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`Chromium did not report the entry runtime result. Last value: ${JSON.stringify(lastValue)}${lastError ? `; last error: ${lastError.message}` : ""}`);
}

test("server entry shell loads unmodified relative JS, fetch, CSS and images in Chromium", { timeout: 90_000 }, async (t) => {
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
  let session;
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
    </script></body></html>`;

    session = await launchChromium(chromium, `${origin}/`, profile);
    await session.cdp.send("Runtime.enable");
    const result = await waitForChromiumResult(session.cdp);
    assert.match(result, /^js=42,lazy=7,fetch=9,dynamic=11,location=13,import=17,css=rgb\(12, 34, 56\),image=true,entry=true,base=true$/);
  } finally {
    await session?.close();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
