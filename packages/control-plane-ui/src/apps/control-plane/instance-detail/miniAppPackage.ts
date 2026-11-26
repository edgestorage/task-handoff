import { init as initModuleLexer, parse as parseModule } from "es-module-lexer/js";
import { createMiniAppNavigationGuardScript } from "@task-handoff/control-plane-client";

export interface MiniAppPackageFile {
  path: string;
  bytes: Uint8Array;
}

export interface MaterializeMiniAppPackageOptions {
  bridgeScript?: string;
  createObjectUrl?: (blob: Blob) => string;
}

const MODULE_SPECIFIER_PREFIX = "mini-app-package";
const decoder = new TextDecoder();
const contentTypes = new Map([
  ["avif", "image/avif"], ["css", "text/css"], ["gif", "image/gif"], ["html", "text/html"],
  ["htm", "text/html"], ["ico", "image/x-icon"], ["jpeg", "image/jpeg"], ["jpg", "image/jpeg"],
  ["js", "text/javascript"], ["json", "application/json"], ["mjs", "text/javascript"],
  ["png", "image/png"], ["svg", "image/svg+xml"], ["wasm", "application/wasm"],
  ["webp", "image/webp"], ["woff", "font/woff"], ["woff2", "font/woff2"], ["xhtml", "application/xhtml+xml"],
]);

let moduleLexerReady: Promise<void> | undefined;

function ensureModuleLexer() {
  moduleLexerReady ||= initModuleLexer();
  return moduleLexerReady;
}

function extensionOf(path: string) {
  return path.split(".").at(-1)?.toLowerCase() || "";
}

function isHtmlPath(path: string) {
  return ["html", "htm", "xhtml"].includes(extensionOf(path));
}

function isCssPath(path: string) {
  return extensionOf(path) === "css";
}

export function miniAppContentType(path: string) {
  return contentTypes.get(extensionOf(path)) || "application/octet-stream";
}

export function miniAppDirectoryOf(path: string) {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

export function resolveMiniAppPackagePath(reference: string, baseDirectory: string) {
  const value = reference.trim();
  if (!value || value.startsWith("#") || value.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(value)) return "";
  const pathPart = value.split(/[?#]/, 1)[0];
  if (!pathPart) return "";
  const combined = pathPart.startsWith("/") ? pathPart.slice(1) : `${baseDirectory}/${pathPart}`;
  const parts: string[] = [];
  for (const part of combined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return "";
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function encodeSpecifierSegment(segment: string) {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function miniAppModuleSpecifier(path: string) {
  return `${MODULE_SPECIFIER_PREFIX}/${path.split("/").map(encodeSpecifierSegment).join("/")}`;
}

export function createMiniAppImportMap(
  files: readonly MiniAppPackageFile[],
  urls: ReadonlyMap<string, string>,
) {
  return Object.fromEntries(files
    .filter((file) => !isHtmlPath(file.path) && urls.has(file.path))
    .map((file) => [miniAppModuleSpecifier(file.path), urls.get(file.path) as string])
    .sort(([left], [right]) => left.localeCompare(right)));
}

function isPackageRelativeModuleSpecifier(specifier: string) {
  return specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/");
}

export async function rewriteMiniAppJavaScriptModules(source: string, sourcePath: string, validPaths: ReadonlySet<string>) {
  await ensureModuleLexer();
  const [imports] = parseModule(source, sourcePath);
  const baseDirectory = miniAppDirectoryOf(sourcePath);
  const replacements: Array<{ start: number; end: number; value: string }> = [];
  for (const item of imports) {
    if (!item.specifier || !isPackageRelativeModuleSpecifier(item.specifier)) continue;
    if ("glob" in item && item.glob) continue;
    const resolved = resolveMiniAppPackagePath(item.specifier, baseDirectory);
    if (!resolved) continue;
    if (!validPaths.has(resolved)) {
      throw new Error(`Mini-app frontend module import was not found: ${item.specifier} (from ${sourcePath})`);
    }
    const quote = item.type === "dynamic" ? source[item.start] : "";
    const specifier = miniAppModuleSpecifier(resolved);
    replacements.push({
      start: item.start,
      end: item.end,
      value: quote && quote === source[item.end - 1] ? `${quote}${specifier}${quote}` : specifier,
    });
  }
  let rewritten = source;
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    rewritten = `${rewritten.slice(0, replacement.start)}${replacement.value}${rewritten.slice(replacement.end)}`;
  }
  return rewritten;
}

interface CssReference {
  start: number;
  end: number;
  endOffset: number;
}

function skipCssWhitespaceAndComments(source: string, start: number) {
  let cursor = start;
  while (cursor < source.length) {
    if (/\s/.test(source[cursor] || "")) {
      cursor += 1;
      continue;
    }
    if (source.startsWith("/*", cursor)) {
      const end = source.indexOf("*/", cursor + 2);
      cursor = end < 0 ? source.length : end + 2;
      continue;
    }
    break;
  }
  return cursor;
}

function readCssString(source: string, start: number) {
  const quote = source[start];
  let cursor = start + 1;
  while (cursor < source.length) {
    if (source[cursor] === "\\") {
      cursor += 2;
      continue;
    }
    if (source[cursor] === quote) {
      return { start: start + 1, end: cursor, endOffset: cursor + 1 };
    }
    cursor += 1;
  }
  return undefined;
}

function readCssUrl(source: string, start: number) {
  let cursor = skipCssWhitespaceAndComments(source, start + 4);
  if (source[cursor] === '"' || source[cursor] === "'") {
    const value = readCssString(source, cursor);
    if (!value) return undefined;
    const close = skipCssWhitespaceAndComments(source, value.endOffset);
    if (source[close] !== ")") return undefined;
    return { start: value.start, end: value.end, endOffset: close + 1 };
  }
  const referenceStart = cursor;
  while (cursor < source.length && source[cursor] !== ")") {
    cursor += source[cursor] === "\\" ? 2 : 1;
  }
  if (source[cursor] !== ")") return undefined;
  let referenceEnd = cursor;
  while (referenceEnd > referenceStart && /\s/.test(source[referenceEnd - 1] || "")) referenceEnd -= 1;
  return { start: referenceStart, end: referenceEnd, endOffset: cursor + 1 };
}

function findCssRuleEnd(source: string, start: number) {
  let cursor = start;
  let depth = 0;
  while (cursor < source.length) {
    if (source.startsWith("/*", cursor)) {
      const end = source.indexOf("*/", cursor + 2);
      cursor = end < 0 ? source.length : end + 2;
      continue;
    }
    const character = source[cursor];
    if (character === '"' || character === "'") {
      const value = readCssString(source, cursor);
      cursor = value?.endOffset ?? source.length;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (character === ";" && depth === 0) return cursor + 1;
    cursor += 1;
  }
  return source.length;
}

function readCssImport(source: string, start: number) {
  let cursor = skipCssWhitespaceAndComments(source, start + "@import".length);
  let reference: CssReference | undefined;
  if (/^url\(/i.test(source.slice(cursor, cursor + 4))) {
    reference = readCssUrl(source, cursor);
  } else if (source[cursor] === '"' || source[cursor] === "'") {
    const value = readCssString(source, cursor);
    if (value) reference = { start: value.start, end: value.end, endOffset: value.endOffset };
  }
  return reference ? { ...reference, ruleEnd: findCssRuleEnd(source, reference.endOffset) } : undefined;
}

function isCssIdentifierCharacter(character: string | undefined) {
  return Boolean(character && /[a-z0-9_-]/i.test(character));
}

export function rewriteMiniAppCss(
  source: string,
  baseDirectory: string,
  urlTarget: (path: string) => string | undefined,
  importTarget: (path: string) => string | null | undefined,
) {
  let cursor = 0;
  let output = "";
  while (cursor < source.length) {
    if (source.startsWith("/*", cursor)) {
      const end = source.indexOf("*/", cursor + 2);
      const next = end < 0 ? source.length : end + 2;
      output += source.slice(cursor, next);
      cursor = next;
      continue;
    }
    if (source[cursor] === '"' || source[cursor] === "'") {
      const value = readCssString(source, cursor);
      const next = value?.endOffset ?? source.length;
      output += source.slice(cursor, next);
      cursor = next;
      continue;
    }
    if (/^@import\b/i.test(source.slice(cursor, cursor + "@import".length)) && !isCssIdentifierCharacter(source[cursor - 1])) {
      const rule = readCssImport(source, cursor);
      if (!rule) {
        output += source[cursor];
        cursor += 1;
        continue;
      }
      const reference = source.slice(rule.start, rule.end);
      const resolved = resolveMiniAppPackagePath(reference, baseDirectory);
      const target = resolved ? importTarget(resolved) : undefined;
      if (target === null) {
        cursor = rule.ruleEnd;
        continue;
      }
      output += source.slice(cursor, rule.start);
      output += target === undefined ? reference : target;
      output += source.slice(rule.end, rule.ruleEnd);
      cursor = rule.ruleEnd;
      continue;
    }
    if (/^url\(/i.test(source.slice(cursor, cursor + 4)) && !isCssIdentifierCharacter(source[cursor - 1])) {
      const url = readCssUrl(source, cursor);
      if (!url) {
        output += source[cursor];
        cursor += 1;
        continue;
      }
      const reference = source.slice(url.start, url.end);
      const resolved = resolveMiniAppPackagePath(reference, baseDirectory);
      const target = resolved ? urlTarget(resolved) : undefined;
      output += source.slice(cursor, url.start);
      output += target === undefined ? reference : target;
      output += source.slice(url.end, url.endOffset);
      cursor = url.endOffset;
      continue;
    }
    output += source[cursor];
    cursor += 1;
  }
  return output;
}

function escapeJsonForHtml(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export async function rewriteMiniAppHtml(
  html: string,
  entry: string,
  urls: ReadonlyMap<string, string>,
  validPaths: ReadonlySet<string>,
  importMap: Readonly<Record<string, string>>,
  bridgeScript?: string,
) {
  const document = new DOMParser().parseFromString(html, "text/html");
  const baseDirectory = miniAppDirectoryOf(entry);
  document.querySelector("base")?.remove();
  for (const meta of document.querySelectorAll("meta[http-equiv]")) {
    const directive = meta.getAttribute("http-equiv")?.toLowerCase();
    if (directive === "content-security-policy" || directive === "refresh") meta.remove();
  }
  for (const element of document.querySelectorAll("script[type='importmap']")) element.remove();
  for (const element of document.querySelectorAll("[src], [href], [poster]")) {
    for (const attribute of ["src", "href", "poster"]) {
      const reference = element.getAttribute(attribute);
      if (!reference) continue;
      const resolved = resolveMiniAppPackagePath(reference, baseDirectory);
      const target = resolved ? urls.get(resolved) : undefined;
      if (target) element.setAttribute(attribute, target);
    }
  }
  for (const element of document.querySelectorAll("[srcset]")) {
    const srcset = element.getAttribute("srcset") || "";
    element.setAttribute("srcset", srcset.split(",").map((candidate) => {
      const [reference, descriptor] = candidate.trim().split(/\s+/, 2);
      const resolved = resolveMiniAppPackagePath(reference || "", baseDirectory);
      const target = resolved ? urls.get(resolved) : undefined;
      return target ? [target, descriptor].filter(Boolean).join(" ") : candidate.trim();
    }).join(", "));
  }
  for (const element of document.querySelectorAll("[style]")) {
    element.setAttribute("style", rewriteMiniAppCss(
      element.getAttribute("style") || "",
      baseDirectory,
      (path) => urls.get(path),
      (path) => urls.get(path),
    ));
  }
  for (const element of document.querySelectorAll("style")) {
    element.textContent = rewriteMiniAppCss(
      element.textContent || "",
      baseDirectory,
      (path) => urls.get(path),
      (path) => urls.get(path),
    );
  }
  for (const script of document.querySelectorAll("script[type]")) {
    if (script.getAttribute("type")?.trim().toLowerCase() !== "module" || script.hasAttribute("src")) continue;
    script.textContent = await rewriteMiniAppJavaScriptModules(script.textContent || "", entry, validPaths);
  }
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; script-src blob: 'unsafe-inline'; style-src blob: 'unsafe-inline'; img-src blob: data:; font-src blob: data:; media-src blob: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  document.head.prepend(policy);
  const navigationGuard = document.createElement("script");
  navigationGuard.textContent = createMiniAppNavigationGuardScript();
  document.head.insertBefore(navigationGuard, policy.nextSibling);
  let insertionPoint: ChildNode | null = navigationGuard.nextSibling;
  if (bridgeScript) {
    const bridge = document.createElement("script");
    bridge.textContent = bridgeScript;
    document.head.insertBefore(bridge, insertionPoint);
    insertionPoint = bridge.nextSibling;
  }
  if (Object.keys(importMap).length) {
    const map = document.createElement("script");
    map.type = "importmap";
    map.textContent = escapeJsonForHtml({ imports: importMap });
    document.head.insertBefore(map, insertionPoint);
  }
  return `<!doctype html>\n${document.documentElement.outerHTML}`;
}

export async function materializeMiniAppPackage(
  files: readonly MiniAppPackageFile[],
  entry: string,
  options: MaterializeMiniAppPackageOptions = {},
) {
  await ensureModuleLexer();
  const fileMap = new Map(files.map((file) => [file.path, file]));
  const entryFile = fileMap.get(entry);
  if (!entryFile) throw new Error(`Mini-app frontend entry was not found: ${entry}`);
  const validPaths = new Set(fileMap.keys());
  const urls = new Map<string, string>();
  const createObjectUrl = options.createObjectUrl || ((blob: Blob) => URL.createObjectURL(blob));
  const createBlobUrl = (content: string | Uint8Array, type: string) => {
    const part = typeof content === "string" ? content : new Uint8Array(content as Uint8Array).slice().buffer;
    const url = createObjectUrl(new Blob([part], { type }));
    return url;
  };

  for (const file of files) {
    if (isCssPath(file.path) || isHtmlPath(file.path)) continue;
    const extension = extensionOf(file.path);
    if (extension === "js" || extension === "mjs") continue;
    urls.set(file.path, createBlobUrl(file.bytes, miniAppContentType(file.path)));
  }

  for (const file of files) {
    if (!["js", "mjs"].includes(extensionOf(file.path))) continue;
    const source = await rewriteMiniAppJavaScriptModules(decoder.decode(file.bytes), file.path, validPaths);
    urls.set(file.path, createBlobUrl(source, miniAppContentType(file.path)));
  }

  const cssUrls = new Map<string, string>();
  const visiting = new Set<string>();
  const materializeCss = (path: string): string => {
    const cached = cssUrls.get(path);
    if (cached) return cached;
    const file = fileMap.get(path);
    if (!file) throw new Error(`Mini-app frontend stylesheet was not found: ${path}`);
    visiting.add(path);
    const css = rewriteMiniAppCss(
      decoder.decode(file.bytes),
      miniAppDirectoryOf(path),
      (reference) => urls.get(reference),
      (reference) => {
        if (visiting.has(reference)) return null;
        if (!isCssPath(reference) || !fileMap.has(reference)) {
          throw new Error(`Mini-app frontend stylesheet import was not found: ${reference} (from ${path})`);
        }
        return materializeCss(reference);
      },
    );
    visiting.delete(path);
    const url = createBlobUrl(css, "text/css");
    cssUrls.set(path, url);
    urls.set(path, url);
    return url;
  };
  for (const file of files) {
    if (isCssPath(file.path)) materializeCss(file.path);
  }

  const importMap = createMiniAppImportMap(files, urls);
  const html = await rewriteMiniAppHtml(
    decoder.decode(entryFile.bytes),
    entry,
    urls,
    validPaths,
    importMap,
    options.bridgeScript,
  );
  return {
    entryUrl: createBlobUrl(html, "text/html"),
    importMap,
  };
}
