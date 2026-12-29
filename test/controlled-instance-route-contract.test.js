const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { nodeRouteSurface, normalizedPath } = require("./fixtures/controlled-instance-route-surface.js");

const root = path.resolve(__dirname, "..");
const serverPath = path.join(root, "controlled-instance-rs", "crates", "instance", "src", "server.rs");
const remoteDesktopPath = path.join(root, "controlled-instance-rs", "crates", "instance", "src", "remote_desktop.rs");
const browserControlPath = path.join(root, "controlled-instance-rs", "crates", "instance", "src", "browser_control_routes.rs");
const browserCdpPath = path.join(root, "controlled-instance-rs", "crates", "instance", "src", "browser_cdp_bridge.rs");
const thctlInstanceRoutesPath = path.join(root, "controlled-instance-rs", "crates", "instance", "src", "thctl_instance_connection_routes.rs");
const agentSubscriptionRoutesPath = path.join(root, "controlled-instance-rs", "crates", "instance", "src", "server", "agent_subscription_routes.rs");
const matrixPath = path.join(root, "controlled-instance-rs", "docs", "http-route-matrix.md");

const BASELINE_HEADING = "## `v0.0.47` compatibility baseline";
const TARGET_HEADING = "## Target-current Node extensions after `v0.0.47`";
const BASELINE_ROUTE_COUNT = 202;
const FEATURE_DISABLED_FALLBACKS = new Set([
  "ANY /api/internal/node-agent/th-mini-apps",
  "ANY /api/internal/node-agent/th-mini-apps/*",
]);
const POST_BASELINE_ROUTES = new Set([
  "DELETE /api/internal/agent-tools/th-mini-app/mcp",
  "GET /api/internal/agent-tools/th-mini-app/mcp",
  "POST /api/internal/agent-tools/th-mini-app/mcp",
  "DELETE /api/browser-control/access",
  "DELETE /api/browser-control/creation-context",
  "DELETE /api/browser-control/sources/{}",
  "GET /api/browser-control/access",
  "GET /api/browser-control/creation-context",
  "GET /api/browser-control/relay",
  "GET /api/apps/install-environment",
  "PUT /api/apps/install-environment",
  "POST /api/apps/install-environment/test",
  "POST /api/apps/install-environment/prepare",
  "GET /api/ai-sessions/{}/repository/files/content",
  "POST /api/ai-sessions/{}/repository/index/stage-hunk",
  "GET /api/ai-sessions/{}/runtime-files/content",
  "GET /api/ai-sessions/{}/runtime-files/directories",
  "GET /api/ai-sessions/{}/runtime-files/drives",
  "GET /api/ai-sessions/{}/runtime-files/files",
  "POST /api/ai-sessions/{}/runtime-files/files",
  "PUT /api/ai-sessions/{}/runtime-files/files",
  "DELETE /api/ai-sessions/{}/runtime-files/files",
  "POST /api/ai-sessions/{}/runtime-files/files/rename",
  "GET /api/ai-sessions/{}/runtime-files/files/search",
  "GET /api/ai-sessions/{}/active-message",
  "POST /api/ai-sessions/history/search",
  "GET /api/ai-sessions/{}/mentions/browser-targets",
  "GET /api/ai-sessions/{}/mentions/resources",
  "GET /api/apps/sessions/{}/repository/files/content",
  "POST /api/apps/sessions/{}/repository/index/stage-hunk",
  "GET /api/apps/sessions/{}/runtime-files/content",
  "GET /api/apps/sessions/{}/runtime-files/directories",
  "GET /api/apps/sessions/{}/runtime-files/drives",
  "GET /api/apps/sessions/{}/runtime-files/files",
  "POST /api/apps/sessions/{}/runtime-files/files",
  "PUT /api/apps/sessions/{}/runtime-files/files",
  "DELETE /api/apps/sessions/{}/runtime-files/files",
  "POST /api/apps/sessions/{}/runtime-files/files/rename",
  "GET /api/apps/sessions/{}/runtime-files/files/search",
  "GET /api/apps/sessions/{}/terminal-snapshot",
  "POST /api/apps/sessions/{}/terminal-input",
  "GET /api/ai-sessions/{}/turns/{}/tool-activity",
  "GET /api/ai-sessions/{}/turns/{}/tool-activity/{}/image",
  "POST /api/ai-sessions/{}/unread",
  "GET /api/ai-sessions/{}/side-chats",
  "POST /api/ai-sessions/{}/side-chats",
  "DELETE /api/ai-sessions/{}/side-chats/{}",
  "PUT /api/ai-sessions/{}/color-tags/{}",
  "PUT /api/ai-sessions/{}/pinned",
  "POST /api/internal/node-agent/story-ai-sessions/closed-summaries",
  "GET /api/internal/node-agent/session-trigger-sources",
  "POST /api/internal/node-agent/session-trigger-sources/events",
  "GET /devtools/browser/{}",
  "GET /devtools/page/{}",
  "GET /json/close/{}",
  "GET /json/list",
  "GET /json/list/",
  "GET /json/new",
  "GET /json/protocol",
  "GET /json/protocol/",
  "GET /json/version",
  "GET /json/version/",
  "POST /api/browser-control/access",
  "POST /api/browser-control/access-requests/{}/deny",
  "POST /api/browser-control/sources",
  "POST /api/browser-control/sources/{}/deltas",
  "PUT /api/browser-control/creation-context",
  "PUT /api/browser-control/policy",
  "PUT /api/browser-control/sources/{}/snapshot",
  "PUT /json/new",
  "GET /api/internal/remote-desktop/attach",
  "GET /api/internal/remote-desktop/fallback/{}",
  "GET /api/internal/remote-desktop/permissions",
  "GET /api/internal/remote-desktop/settings",
  "PUT /api/internal/ai-session-next-input-suggestion-settings",
  "PUT /api/internal/opencode-settings",
  "POST /api/internal/remote-desktop/force-stop",
  "POST /api/internal/remote-desktop/permissions/request",
  "POST /api/internal/remote-desktop/preflight",
  "POST /api/internal/remote-desktop/reserve",
  "POST /api/internal/remote-desktop/snapshot",
  "POST /api/internal/remote-desktop/sources",
  "POST /api/internal/remote-desktop/stop",
  "POST /api/internal/remote-desktop/takeover",
  "PUT /api/internal/remote-desktop/settings",
  "GET /api/thctl-instance-connections",
  "POST /api/thctl-instance-connections/requests/{}/decision",
  "DELETE /api/thctl-instance-connections/connections/{}",
  "POST /api/internal/thctl-instance-http",
  "GET /api/internal/thctl-instance-ws",
  "GET /api/internal/thctl-instance-connection",
  "DELETE /api/internal/node-agent/th-mini-apps/{}/bridge/sessions/{}",
  "GET /api/internal/node-agent/th-mini-apps/manifests/{}/frontends/{}",
  "GET /api/internal/node-agent/th-mini-apps/manifests/{}/frontends/{}/files/*",
  "POST /api/internal/node-agent/th-mini-apps/gc",
  "POST /api/internal/node-agent/th-mini-apps/project",
  "POST /api/internal/node-agent/th-mini-apps/store/ingest",
  "POST /api/internal/node-agent/th-mini-apps/agent/cancel",
  "POST /api/internal/node-agent/th-mini-apps/agent/invoke",
  "POST /api/internal/node-agent/th-mini-apps/prepare",
  "POST /api/internal/node-agent/th-mini-apps/{}/bridge/sessions",
  "POST /api/internal/node-agent/th-mini-apps/{}/bridge/sessions/{}/backend/cancel",
  "POST /api/internal/node-agent/th-mini-apps/{}/bridge/sessions/{}/backend/catalog",
  "POST /api/internal/node-agent/th-mini-apps/{}/bridge/sessions/{}/backend/invoke",
  "POST /api/internal/node-agent/th-mini-apps/{}/bridge/sessions/{}/backend/debug-invoke",
  "POST /api/repository/ai-session-workspace/mentions/files",
  "PUT /api/thctl-instance-connections/connect",
  "PUT /api/thctl-instance-connections/default",
  "GET /api/trigger-templates",
  "POST /api/trigger-templates",
  "PUT /api/trigger-templates/{}",
  "DELETE /api/trigger-templates/{}",
  "GET /api/trigger-templates/{}/session-triggers",
  "POST /api/trigger-templates/{}/propagate",
  "GET /api/ai-sessions/{}/triggers",
  "POST /api/ai-sessions/{}/triggers",
  "POST /api/ai-sessions/{}/triggers/apply",
  "GET /api/ai-sessions/{}/triggers/runs",
  "PATCH /api/ai-sessions/{}/triggers/{}",
  "DELETE /api/ai-sessions/{}/triggers/{}",
  "POST /api/ai-sessions/{}/triggers/{}/cancel",
  "POST /api/ai-sessions/{}/triggers/{}/run",
  "GET /api/agent-subscriptions/{}",
  "GET /api/agent-subscriptions/{}/models",
  "GET /api/agent-subscriptions/{}/models/diff",
  "GET /api/agent-subscriptions/{}/usage",
  "POST /api/agent-subscriptions/{}/login",
  "POST /api/agent-subscriptions/{}/login/cancel",
  "POST /api/agent-subscriptions/{}/logout",
  "POST /api/agent-subscriptions/{}/reload",
  "GET /api/internal/codex-builtin-provider",
  "PUT /api/internal/codex-builtin-provider",
  "POST /api/internal/codex-builtin-provider/apply",
]);
const TARGET_ROUTE_COUNT = BASELINE_ROUTE_COUNT + POST_BASELINE_ROUTES.size;
const WEB_PROXY_METHODS = ["DELETE", "GET", "OPTIONS", "PATCH", "POST", "PUT"];
const WEB_PROXY_ALIAS_PATH = "/api/apps/sessions/{}/web/";
const WEB_PROXY_PATH = "/api/apps/sessions/{}/web/*";
const RUST_SENTINEL_ROUTE = "ANY /api/*";
function sorted(values) {
  return [...values].sort();
}

function matrixRouteSurface(markdown) {
  const routes = [];
  let section;
  for (const line of markdown.split("\n")) {
    if (line === BASELINE_HEADING) {
      section = "baseline";
      continue;
    }
    if (line === TARGET_HEADING) {
      section = "target-current";
      continue;
    }
    if (line.startsWith("## ")) section = undefined;
    if (!section) continue;

    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 5) continue;
    const method = cells[0].match(/^`([A-Z]+)`$/)?.[1];
    const routePath = cells[1].match(/^`([^`]+)`$/)?.[1];
    if (!method || !routePath) continue;
    routes.push({
      section,
      method,
      path: normalizedPath(routePath),
      transport: cells[3],
      websocket: cells[3] === "WebSocket" || cells[3] === "HTTP/WS proxy",
    });
  }
  return routes;
}

function routeBlocks(source) {
  const result = [];
  let cursor = 0;
  while ((cursor = source.indexOf(".route(", cursor)) >= 0) {
    let index = cursor + ".route(".length;
    const start = index;
    let depth = 1;
    let quote = false;
    let escape = false;
    for (; index < source.length; index += 1) {
      const character = source[index];
      if (quote) {
        if (escape) escape = false;
        else if (character === "\\") escape = true;
        else if (character === '"') quote = false;
        continue;
      }
      if (character === '"') quote = true;
      else if ("([{".includes(character)) depth += 1;
      else if (")]}".includes(character)) {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    result.push({ block: source.slice(start, index), start });
    cursor = index + 1;
  }
  return result;
}

function rustRouteStringConstants() {
  const constants = new Map();
  for (const relative of [
    "controlled-instance-rs/crates/instance/src/server.rs",
    "controlled-instance-rs/crates/protocol/src/thctl_instance_connections.rs",
    "controlled-instance-rs/crates/protocol/src/th_mini_apps.rs",
    "controlled-instance-rs/crates/protocol/src/thctl_instance_control.rs",
  ]) {
    const source = fs.readFileSync(path.join(root, relative), "utf8");
    for (const match of source.matchAll(/^(?:pub )?const ([A-Z0-9_]+): &str =\s*"([^"]*)";/gm)) {
      constants.set(match[1], match[2]);
    }
  }
  return constants;
}

function rustRoutePath(expression, constants) {
  const source = expression.trim();
  const literal = source.match(/^"([^"]*)"$/);
  if (literal) return literal[1];
  if (constants.has(source)) return constants.get(source);
  const formatted = source.match(/^&\s*format!\("([^"]*)"\)$/);
  if (!formatted) return undefined;
  let output = "";
  for (let index = 0; index < formatted[1].length; index += 1) {
    const character = formatted[1][index];
    if (character === "{" && formatted[1][index + 1] === "{") {
      output += "{";
      index += 1;
    } else if (character === "}" && formatted[1][index + 1] === "}") {
      output += "}";
      index += 1;
    } else if (character === "{") {
      const end = formatted[1].indexOf("}", index + 1);
      if (end === -1) return undefined;
      const name = formatted[1].slice(index + 1, end);
      if (name === "prefix") {
        output += "{prefix}";
        index = end;
        continue;
      }
      const value = constants.get(name);
      if (value === undefined) return undefined;
      output += value;
      index = end;
    } else {
      output += character;
    }
  }
  return output;
}

function firstRustRouteArgument(block) {
  const start = block.startsWith(".route(") ? ".route(".length : 0;
  let depth = 0;
  let quote = false;
  let escape = false;
  for (let index = start; index < block.length; index += 1) {
    const character = block[index];
    if (quote) {
      if (escape) escape = false;
      else if (character === "\\") escape = true;
      else if (character === '"') quote = false;
      continue;
    }
    if (character === '"') quote = true;
    else if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (character === "," && depth === 0) {
      return { expression: block.slice(start, index), rest: block.slice(index + 1) };
    }
  }
  return undefined;
}

function parseRustRoute(block, origin, constants) {
  const first = firstRustRouteArgument(block);
  if (!first) return undefined;
  const routePath = rustRoutePath(first.expression, constants);
  if (!routePath) return undefined;
  const chain = first.rest;
  const methods = new Map();
  const methodPattern = /(?:^|\.)\s*(get|post|put|patch|delete|options|any)\(\s*([A-Za-z_][A-Za-z0-9_]*)/g;
  for (const match of chain.matchAll(methodPattern)) {
    methods.set(match[1].toUpperCase() === "ANY" ? "ANY" : match[1].toUpperCase(), match[2]);
  }
  return { path: routePath, methods, origin };
}

function rustFunctions(source) {
  const functions = new Map();
  const declarations = [...source.matchAll(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>\n]*>)?\s*\(/gm)];
  for (let index = 0; index < declarations.length; index += 1) {
    const declaration = declarations[index];
    const start = declaration.index;
    const end = declarations[index + 1]?.index ?? source.length;
    functions.set(declaration[1], source.slice(start, end));
  }
  return functions;
}

function functionSupportsWebSocket(name, functions, seen = new Set()) {
  if (seen.has(name)) return false;
  seen.add(name);
  const body = functions.get(name);
  if (!body) return false;
  if (body.includes("WebSocketUpgrade") || body.includes("on_upgrade(")) return true;
  if (body.includes("header::UPGRADE") && body.includes('"websocket"')) return true;
  for (const match of body.matchAll(/\b([a-z_][a-z0-9_]*)\s*\(/g)) {
    if (functions.has(match[1]) && functionSupportsWebSocket(match[1], functions, seen)) return true;
  }
  return false;
}

function rustRouteSurface() {
  const server = fs.readFileSync(serverPath, "utf8");
  const testModule = server.lastIndexOf("#[cfg(test)]");
  assert.notEqual(testModule, -1, "server.rs must keep tests behind #[cfg(test)]");
  const serverProduction = server.slice(0, testModule);
  const desktop = serverProduction.includes(".merge(crate::remote_desktop::routes(")
    ? fs.readFileSync(remoteDesktopPath, "utf8").split("#[cfg(test)]")[0]
    : "";
  const browserControl = serverProduction.includes(".merge(crate::browser_control_routes::routes(")
    ? fs.readFileSync(browserControlPath, "utf8").split("#[cfg(test)]")[0]
    : "";
  const browserCdp = serverProduction.includes(".merge(crate::browser_cdp_bridge::routes(")
    ? fs.readFileSync(browserCdpPath, "utf8").split("#[cfg(test)]")[0]
    : "";
  const thctlInstanceRoutes = serverProduction.includes(".merge(crate::thctl_instance_connection_routes::routes(")
    ? fs.readFileSync(thctlInstanceRoutesPath, "utf8").split("#[cfg(test)]")[0]
    : "";
  const thMiniApps = serverProduction.includes(".merge(crate::th_mini_apps_routes::routes(")
    ? fs.readFileSync(path.join(root, "controlled-instance-rs", "crates", "instance", "src", "th_mini_apps_routes.rs"), "utf8").split("#[cfg(test)]")[0]
    : "";
  const agentSubscriptionRoutes = serverProduction.includes(".merge(agent_subscription_routes::routes())")
    ? fs.readFileSync(agentSubscriptionRoutesPath, "utf8").split("#[cfg(test)]")[0]
    : "";
  // Separate source modules with a synthetic function boundary so the last
  // helper in one module cannot absorb the next module's imports when the
  // lightweight function indexer slices declarations.
  const production = [serverProduction, desktop, browserControl, browserCdp, thctlInstanceRoutes, thMiniApps, agentSubscriptionRoutes]
    .flatMap((source, index) => [source, `fn __route_file_boundary_${index}() {}`])
    .join("\n");
  const functions = rustFunctions(production);
  const routeConstants = rustRouteStringConstants();
  const mergePrefixes = new Map();
  for (const match of serverProduction.matchAll(/\.merge\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*"([^"]+)"\s*\)\s*\)/g)) {
    const prefixes = mergePrefixes.get(match[1]) ?? [];
    prefixes.push(match[2]);
    mergePrefixes.set(match[1], prefixes);
  }
  const routes = new Map();
  const unresolved = [];

  for (const { block, start } of routeBlocks(production)) {
    const route = parseRustRoute(block, block.slice(0, 80), routeConstants);
    if (!route) {
      unresolved.push("unparsed .route() registration");
      continue;
    }
    if (route.methods.size === 0) unresolved.push(`no methods for ${route.path}`);
    const routeFunction = [...production.slice(0, start).matchAll(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/gm)].at(-1)?.[1];
    const prefixes = mergePrefixes.get(routeFunction) ?? ["/api/ai-sessions/{id}/repository", "/api/apps/sessions/{id}/repository"];
    const paths = route.path.includes("{prefix}")
      ? prefixes.map((prefix) => route.path.replace("{prefix}", prefix))
      : [route.path];
    for (const routePath of paths) {
      for (const [method, handler] of route.methods) {
        const key = `${method} ${normalizedPath(routePath)}`;
        routes.set(key, {
          method,
          path: normalizedPath(routePath),
          websocket: method === "GET" && functionSupportsWebSocket(handler, functions),
          handler,
        });
      }
    }
  }

  return { routes, unresolved };
}

const releaseRouteSnapshot = JSON.parse(fs.readFileSync(
  path.join(root, "controlled-instance-rs/docs/fixtures/node-routes-v0.0.47.json"), "utf8",
));

function wireRoutes(routes) {
  return routes.map(({ method, path: routePath, websocket }) =>
    `${method} ${routePath} websocket=${websocket}`,
  ).sort();
}

test("matrix compatibility baseline matches pinned release registrations", () => {
  const baseline = matrixRouteSurface(fs.readFileSync(matrixPath, "utf8"))
    .filter((route) => route.section === "baseline");
  assert.deepEqual(wireRoutes(baseline), wireRoutes(releaseRouteSnapshot.routes));
});

test("migration inventory and route evidence use the same compatibility release", () => {
  const inventory = JSON.parse(fs.readFileSync(
    path.join(root, "controlled-instance-rs/docs/migration-inventory.json"), "utf8",
  ));
  assert.equal(inventory.compatibilityBaseline, releaseRouteSnapshot.source.ref);
  const versions = fs.readFileSync(
    path.join(root, "controlled-instance-rs/crates/protocol/src/versions.rs"), "utf8",
  );
  const rustBaseline = versions.match(/pub const COMPATIBILITY_BASELINE: &str = "([^"]+)";/)?.[1];
  assert.equal(rustBaseline, inventory.compatibilityBaseline);
});

test("Node registrations define the baseline and target-current matrix", () => {
  const node = nodeRouteSurface(root);
  const matrix = matrixRouteSurface(fs.readFileSync(matrixPath, "utf8"));
  const baseline = matrix.filter((route) => route.section === "baseline");
  const targetCurrent = matrix.filter((route) => route.section === "target-current");
  const documented = new Set(matrix.map(({ method, path: routePath }) => `${method} ${routePath}`));
  const baselineKeys = new Set(baseline.map(({ method, path: routePath }) => `${method} ${routePath}`));
  const targetKeys = new Set(targetCurrent.map(({ method, path: routePath }) => `${method} ${routePath}`));
  const nodeKeys = new Set(
    [...node.routes.keys()].filter((route) => !FEATURE_DISABLED_FALLBACKS.has(route)),
  );
  const matrixWebSocket = new Set(
    matrix.filter((route) => route.websocket).map(({ method, path: routePath }) => `${method} ${routePath}`),
  );
  const nodeWebSocket = new Set(
    [...node.routes].filter(([, route]) => route.websocket).map(([key]) => key),
  );

  assert.deepEqual(node.unresolved, []);
  assert.deepEqual(node.upgradeListeners, []);
  assert.equal(baseline.length, BASELINE_ROUTE_COUNT);
  assert.equal(baselineKeys.size, BASELINE_ROUTE_COUNT);
  assert.equal(targetKeys.size, POST_BASELINE_ROUTES.size);
  assert.deepEqual(sorted(targetKeys), sorted(POST_BASELINE_ROUTES));
  assert.equal(nodeKeys.size, TARGET_ROUTE_COUNT);
  assert.deepEqual(sorted(documented), sorted(nodeKeys));
  assert.deepEqual(
    sorted([...baselineKeys].filter((route) => POST_BASELINE_ROUTES.has(route))),
    [],
  );
  assert.deepEqual(sorted([...nodeKeys].filter((route) => !baselineKeys.has(route) && !targetKeys.has(route))), []);
  assert.deepEqual(sorted(matrixWebSocket), sorted(nodeWebSocket));
});

test("Rust production router exactly matches the Node route contract", () => {
  const node = nodeRouteSurface(root);
  const rust = rustRouteSurface();
  const nodeKeys = new Set(
    [...node.routes.keys()].filter((route) => !FEATURE_DISABLED_FALLBACKS.has(route)),
  );
  const actual = new Map();
  const aliases = new Set();
  const sentinels = new Set();

  for (const [key, route] of rust.routes) {
    if (key === RUST_SENTINEL_ROUTE) {
      sentinels.add(key);
      continue;
    }
    if (route.path === WEB_PROXY_ALIAS_PATH) {
      aliases.add(key);
      const canonicalPath = WEB_PROXY_PATH;
      actual.set(`${route.method} ${canonicalPath}`, { ...route, path: canonicalPath });
      continue;
    }
    actual.set(key, route);
  }

  assert.deepEqual(rust.unresolved, []);
  assert.deepEqual([...sentinels], [RUST_SENTINEL_ROUTE]);
  assert.deepEqual(
    sorted(aliases),
    sorted(WEB_PROXY_METHODS.map((method) => `${method} ${WEB_PROXY_ALIAS_PATH}`)),
  );
  assert.deepEqual(sorted([...actual.keys()].filter((route) => !nodeKeys.has(route))), []);
  assert.deepEqual(sorted([...nodeKeys].filter((route) => !actual.has(route))), []);
  assert.deepEqual(
    sorted([...actual].filter(([, route]) => route.websocket).map(([key]) => key)),
    sorted([...node.routes].filter(([, route]) => route.websocket).map(([key]) => key)),
  );
  assert.equal(actual.size, TARGET_ROUTE_COUNT);
});
