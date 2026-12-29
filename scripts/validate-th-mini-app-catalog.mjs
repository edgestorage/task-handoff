#!/usr/bin/env node

import crypto from "node:crypto";
import { lookup } from "node:dns/promises";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  TH_MINI_APP_MAX_PACKAGE_BYTES,
} from "../packages/th-mini-app-protocol/src/common.ts";
import {
  isAllowedThMiniAppStoreUrl,
  isThMiniAppLoopbackHostname,
  isThMiniAppPrivateHostname,
} from "../packages/protocol/src/th-mini-app-catalog.ts";
import { parseThMiniAppCatalogDocument } from "../packages/control-plane/src/control-plane/th-mini-app-store/catalog.ts";

const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 60_000;

function usage() {
  return [
    "Usage: node scripts/validate-th-mini-app-catalog.mjs <catalog.json> [options]",
    "",
    "Options:",
    "  --verify-packages   Download each package URL and verify size and SHA-256 digest",
    "  --allow-loopback    Allow loopback HTTP/HTTPS URLs for local development catalogs",
    "  -h, --help          Show this help",
  ].join("\n");
}

function fail(message, code = "invalid_catalog") {
  const error = new Error(message);
  error.code = code;
  throw error;
}

async function assertPublicTarget(url, options) {
  if (!isAllowedThMiniAppStoreUrl(url.toString(), options)) {
    fail(`Package URL must use HTTPS and must not target credentials or a private network: ${url.toString()}`, "invalid_package_url");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isThMiniAppLoopbackHostname(hostname)) {
    if (!options.allowLoopbackDev) fail(`Loopback package URLs require --allow-loopback: ${url.toString()}`, "invalid_package_url");
    return;
  }
  if (isIP(hostname)) {
    if (isThMiniAppPrivateHostname(hostname)) fail(`Package URL targets a private address: ${url.toString()}`, "invalid_package_url");
    return;
  }
  let addresses;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    fail(`Package host could not be resolved: ${hostname} (${error instanceof Error ? error.message : String(error)})`, "package_resolve_failed");
  }
  if (!addresses.length || addresses.some(({ address }) => isThMiniAppPrivateHostname(address))) {
    fail(`Package URL resolves to a private or loopback address: ${url.toString()}`, "invalid_package_url");
  }
}

async function openPackageResponse(urlInput, options) {
  let current = new URL(urlInput);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    await assertPublicTarget(current, options);
    const response = await fetch(current, {
      method: "GET",
      headers: { accept: "application/gzip" },
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      response.body?.cancel().catch(() => undefined);
      if (!location) fail(`Package request redirected without a location header: ${current.toString()}`, "package_download_failed");
      current = new URL(location, current);
      continue;
    }
    if (!response.ok) {
      response.body?.cancel().catch(() => undefined);
      fail(`Package request failed with HTTP ${response.status}: ${current.toString()}`, "package_download_failed");
    }
    const encoding = response.headers.get("content-encoding");
    if (encoding && encoding.toLowerCase() !== "identity") {
      response.body?.cancel().catch(() => undefined);
      fail(`Package response must not use Content-Encoding (${encoding}): ${current.toString()}`, "package_download_failed");
    }
    return { response, url: current.toString() };
  }
  fail(`Package download exceeded ${MAX_REDIRECTS} redirects: ${urlInput}`, "package_download_failed");
}

async function verifyPackage(entry, options) {
  const { response, url } = await openPackageResponse(entry.package.url, options);
  if (!response.body) fail(`Package response has no body: ${url}`, "package_download_failed");
  const reader = response.body.getReader();
  const hash = crypto.createHash("sha256");
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > TH_MINI_APP_MAX_PACKAGE_BYTES) {
        fail(`Package exceeds the supported maximum size: ${entry.miniAppId}@${entry.version}`, "package_too_large");
      }
      if (totalBytes > entry.package.sizeBytes) {
        fail(`Package exceeded the catalog size ${entry.package.sizeBytes}: ${entry.miniAppId}@${entry.version}`, "package_size_mismatch");
      }
      hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (totalBytes !== entry.package.sizeBytes) {
    fail(`Package size mismatch for ${entry.miniAppId}@${entry.version}: expected ${entry.package.sizeBytes}, actual ${totalBytes}`, "package_size_mismatch");
  }
  const digest = `sha256:${hash.digest("hex")}`;
  if (digest !== entry.package.digest) {
    fail(`Package digest mismatch for ${entry.miniAppId}@${entry.version}: expected ${entry.package.digest}, actual ${digest}`, "package_digest_mismatch");
  }
  return digest;
}

async function main() {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      "verify-packages": { type: "boolean", default: false },
      "allow-loopback": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
  });
  if (parsed.values.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const [catalogPath] = parsed.positionals;
  if (!catalogPath) {
    process.stderr.write(`${usage()}\n`);
    process.exitCode = 1;
    return;
  }
  const resolvedPath = path.resolve(catalogPath);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
  } catch (error) {
    fail(`Catalog file could not be read as JSON: ${resolvedPath} (${error instanceof Error ? error.message : String(error)})`);
  }
  const options = { allowLoopbackDev: parsed.values["allow-loopback"] };
  const document = parseThMiniAppCatalogDocument(raw, options);
  if (parsed.values["verify-packages"]) {
    for (const entry of document.entries) {
      await verifyPackage(entry, options);
    }
  }
  process.stdout.write(`${JSON.stringify({
    ok: true,
    catalog: resolvedPath,
    schemaVersion: document.schemaVersion,
    entryCount: document.entries.length,
    packagesVerified: Boolean(parsed.values["verify-packages"]),
  }, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  const record = error && typeof error === "object" ? error : {};
  process.stderr.write(`${JSON.stringify({
    ok: false,
    code: record.code || "invalid_catalog",
    message: error instanceof Error ? error.message : String(error),
  }, null, 2)}\n`);
  process.exitCode = 1;
}
