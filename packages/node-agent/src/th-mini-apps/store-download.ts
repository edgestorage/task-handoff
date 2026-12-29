import crypto from "node:crypto";
import { lookup } from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import {
  isAllowedThMiniAppStoreUrl,
  isThMiniAppLoopbackHostname,
  isThMiniAppPrivateHostname,
} from "@task-handoff/protocol/th-mini-app-catalog";
import {
  TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES,
  type ThMiniAppResolvedCatalogEntry,
} from "@task-handoff/protocol/th-mini-app-store-internal";
import { ThMiniAppDigestSchema } from "@task-handoff/th-mini-app-protocol";

export const TH_MINI_APP_STORE_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
export const TH_MINI_APP_STORE_DOWNLOAD_MAX_REDIRECTS = 5;

export type ThMiniAppStoreDownload = {
  archivePath: string;
  sizeBytes: number;
  digest: string;
  cleanup: () => void;
};

export type ThMiniAppStoreDownloadOptions = {
  allowLoopbackDev?: boolean;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  lookupImpl?: (hostname: string) => Promise<readonly { address: string; family?: number }[]>;
};

type RequestResult = {
  url: URL;
  response: http.IncomingMessage;
};

function downloadError(code: string, message: string, statusCode = 502, cause?: unknown) {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), {
    code,
    statusCode,
  });
}

function isRedirect(statusCode: number) {
  return statusCode === 301 || statusCode === 302 || statusCode === 303
    || statusCode === 307 || statusCode === 308;
}

function allowsResolvedAddress(address: string, allowLoopbackDev: boolean) {
  if (isThMiniAppLoopbackHostname(address)) return allowLoopbackDev;
  return !isThMiniAppPrivateHostname(address);
}

function createGuardedLookup(
  allowLoopbackDev: boolean,
  lookupImpl: ThMiniAppStoreDownloadOptions["lookupImpl"] = (hostname) => lookup(hostname, { all: true, verbatim: true }),
) {
  return (hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
    void lookupImpl(hostname).then((addresses) => {
      const allowed = addresses.filter((entry) => allowsResolvedAddress(entry.address, allowLoopbackDev));
      if (!allowed.length) {
        callback(downloadError(
          "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
          `Package host ${hostname} resolved only to private or disallowed addresses.`,
        ));
        return;
      }
      const requestOptions = options && typeof options === "object" ? options as { all?: unknown } : {};
      if (requestOptions.all) callback(null, allowed);
      else callback(null, allowed[0]!.address, allowed[0]!.family);
    }).catch((error: unknown) => callback(error));
  };
}

function writeAllSync(fd: number, chunk: Buffer) {
  let offset = 0;
  while (offset < chunk.length) {
    offset += fs.writeSync(fd, chunk, offset, chunk.length - offset);
  }
}

function requestOnce(
  url: URL,
  options: { allowLoopbackDev: boolean; timeoutMs: number; lookupImpl?: ThMiniAppStoreDownloadOptions["lookupImpl"] },
): Promise<RequestResult> {
  if (!isAllowedThMiniAppStoreUrl(url.toString(), { allowLoopbackDev: options.allowLoopbackDev })) {
    return Promise.reject(downloadError(
      "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
      "Package URL must use HTTPS and must not contain credentials or target a private network.",
    ));
  }
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      finish(downloadError("TH_MINI_APP_STORE_DOWNLOAD_FAILED", "Package download timed out."));
    }, options.timeoutMs);
    timer.unref?.();
    let request: http.ClientRequest;
    const finish = (error?: Error, result?: RequestResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        request?.destroy();
        reject(error);
      } else if (result) {
        resolve(result);
      }
    };
    try {
      request = transport.request(url, {
        method: "GET",
        agent: false,
        signal: controller.signal,
        headers: {
          accept: "application/gzip, application/octet-stream;q=0.9, */*;q=0.1",
          "accept-encoding": "identity",
          "user-agent": "task-handoff-node-agent",
        },
        lookup: createGuardedLookup(options.allowLoopbackDev, options.lookupImpl) as never,
      }, (response) => {
        finish(undefined, { url, response });
      });
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    request.on("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      finish(code === "TH_MINI_APP_STORE_DOWNLOAD_FAILED"
        ? error
        : downloadError("TH_MINI_APP_STORE_DOWNLOAD_FAILED", `Package download failed: ${error.message}`, 502, error));
    });
    request.end();
  });
}

async function writeResponseToFile(
  result: RequestResult,
  filePath: string,
  input: { expectedSizeBytes: number; maxBytes: number; timeoutMs: number },
): Promise<{ sizeBytes: number; digest: string }> {
  const { response } = result;
  const statusCode = response.statusCode ?? 0;
  if (statusCode !== 200) {
    response.resume();
    throw downloadError("TH_MINI_APP_STORE_DOWNLOAD_FAILED", `Package request failed with HTTP ${statusCode}.`);
  }
  const contentEncoding = String(response.headers["content-encoding"] || "").trim().toLowerCase();
  if (contentEncoding && contentEncoding !== "identity") {
    response.resume();
    throw downloadError(
      "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
      "Package response must not use transfer content-encoding because its size and digest cover the archive bytes.",
    );
  }
  const contentLengthHeader = response.headers["content-length"];
  const contentLength = typeof contentLengthHeader === "string" && /^\d+$/.test(contentLengthHeader.trim())
    ? Number(contentLengthHeader.trim())
    : undefined;
  if (contentLength !== undefined && (contentLength > input.maxBytes || contentLength !== input.expectedSizeBytes)) {
    response.resume();
    throw downloadError(
      "TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH",
      `Package Content-Length ${contentLength} does not match the expected ${input.expectedSizeBytes} bytes.`,
    );
  }

  const hash = crypto.createHash("sha256");
  let sizeBytes = 0;
  const fd = fs.openSync(filePath, "wx", 0o600);
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        response.destroy();
        if (error) reject(error);
        else resolve();
      };
      response.on("data", (raw: Buffer | string) => {
        if (settled) return;
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        sizeBytes += chunk.length;
        if (sizeBytes > input.maxBytes || sizeBytes > input.expectedSizeBytes) {
          finish(downloadError(
            "TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH",
            `Package exceeds the expected ${input.expectedSizeBytes} bytes.`,
          ));
          return;
        }
        hash.update(chunk);
        try {
          writeAllSync(fd, chunk);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      });
      response.on("end", () => finish());
      response.on("aborted", () => finish(downloadError(
        "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
        "Package download was interrupted before the response completed.",
      )));
      response.on("error", (error) => finish(downloadError(
        "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
        `Package download failed: ${error.message}`,
        502,
        error,
      )));
      response.setTimeout(input.timeoutMs, () => {
        finish(downloadError("TH_MINI_APP_STORE_DOWNLOAD_FAILED", "Package download timed out."));
      });
    });
  } finally {
    fs.closeSync(fd);
  }
  if (sizeBytes !== input.expectedSizeBytes) {
    throw downloadError(
      "TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH",
      `Package contained ${sizeBytes} bytes but the catalog declared ${input.expectedSizeBytes} bytes.`,
    );
  }
  return { sizeBytes, digest: `sha256:${hash.digest("hex")}` };
}

export async function downloadThMiniAppStorePackage(
  entry: ThMiniAppResolvedCatalogEntry,
  options: ThMiniAppStoreDownloadOptions = {},
): Promise<ThMiniAppStoreDownload> {
  const allowLoopbackDev = options.allowLoopbackDev
    ?? process.env.TASK_HANDOFF_TH_MINI_APP_STORE_ALLOW_LOOPBACK === "1";
  const timeoutMs = options.timeoutMs ?? TH_MINI_APP_STORE_DOWNLOAD_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? TH_MINI_APP_STORE_DOWNLOAD_MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES;
  const expectedDigest = ThMiniAppDigestSchema.parse(entry.package.digest);
  if (entry.package.sizeBytes > maxBytes) {
    throw downloadError(
      "TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH",
      `Package size ${entry.package.sizeBytes} exceeds the ${maxBytes} byte limit.`,
    );
  }
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "th-mini-app-store-download-"));
  const archivePath = path.join(temporaryRoot, "package.tar.gz");
  const cleanup = () => fs.rmSync(temporaryRoot, { recursive: true, force: true });
  try {
    let current = new URL(entry.package.url);
    for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
      const result = await requestOnce(current, { allowLoopbackDev, timeoutMs, lookupImpl: options.lookupImpl });
      const statusCode = result.response.statusCode ?? 0;
      if (isRedirect(statusCode)) {
        const location = result.response.headers.location;
        result.response.resume();
        if (!location || redirect === maxRedirects) {
          throw downloadError("TH_MINI_APP_STORE_DOWNLOAD_FAILED", "Package redirect could not be followed.");
        }
        try {
          current = new URL(location, current);
        } catch {
          throw downloadError("TH_MINI_APP_STORE_DOWNLOAD_FAILED", "Package redirect URL is invalid.");
        }
        continue;
      }
      const written = await writeResponseToFile(result, archivePath, {
        expectedSizeBytes: entry.package.sizeBytes,
        maxBytes,
        timeoutMs,
      });
      if (written.digest !== expectedDigest) {
        throw downloadError(
          "TH_MINI_APP_STORE_DOWNLOAD_DIGEST_MISMATCH",
          `Package digest ${written.digest} does not match the catalog digest ${expectedDigest}.`,
        );
      }
      return { archivePath, sizeBytes: written.sizeBytes, digest: written.digest, cleanup };
    }
    throw downloadError("TH_MINI_APP_STORE_DOWNLOAD_FAILED", "Package redirect limit exceeded.");
  } catch (error) {
    cleanup();
    throw error;
  }
}
