export type RepositoryMediaKind = "image" | "video" | "audio" | "pdf" | "download";

export function repositoryPreviewKind(path: string) {
  const extension = /\.([^.\\/]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  if (["md", "markdown", "mdown", "mkd", "mdx"].includes(extension)) return "markdown";
  if (extension === "svg") return "svg";
  if (extension === "csv" || extension === "tsv") return "table";
  if (["json", "geojson", "ipynb", "webmanifest", "jsonl", "ndjson"].includes(extension)) return "json";
  if (extension === "html" || extension === "htm") return "html";
  if (["avif", "bmp", "gif", "heic", "heif", "ico", "jpeg", "jpg", "png", "webp", "apng", "jfif"].includes(extension)) return "image";
  if (["mp4", "m4v", "mov", "webm", "ogv", "mkv", "3gp", "mpeg", "mpg"].includes(extension)) return "video";
  if (["mp3", "m4a", "aac", "wav", "ogg", "oga", "flac", "opus", "aif", "aiff", "weba"].includes(extension)) return "audio";
  if (extension === "pdf") return "pdf";
  return "source";
}

export function isRepositoryMediaPath(path: string) {
  const kind = repositoryPreviewKind(path);
  return kind === "image" || kind === "video" || kind === "audio" || kind === "pdf";
}

export function hasRepositorySourceView(path: string) {
  return repositoryPreviewKind(path) !== "source" && !isRepositoryMediaPath(path);
}

export function repositoryMediaKind(contentType?: string | null): RepositoryMediaKind {
  const mime = contentType?.split(";", 1)[0]?.trim().toLowerCase() || "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  return "download";
}

export function repositoryHtmlDocument(content: string) {
  const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1">${content}`;
}

// Validate with JSON.parse, but indent the original tokens so large integers,
// duplicate keys and the spelling of numbers survive the preview unchanged.
export function repositoryFormattedJson(path: string, content: string) {
  const input = content.replace(/^\uFEFF/, "");
  const records = /\.(jsonl|ndjson)$/i.test(path) ? input.split(/\r?\n/).filter((line) => line.trim()) : [input];
  const output: string[] = [];
  let depth = 0;
  let length = 0;
  try {
    for (const record of records) {
      JSON.parse(record);
      if (output.length) output.push("\n");
      for (const [token] of record.matchAll(/"(?:\\.|[^"\\])*"|[^\s"{}\[\],:]+|[{}\[\],:]/g)) {
        const opening = token === "{" || token === "[";
        const closing = token === "}" || token === "]";
        if (closing) depth--;
        const previous = output.at(-1);
        const afterOpen = previous === "{" || previous === "[";
        if ((afterOpen && !closing) || previous === "," || (closing && !afterOpen)) {
          const indent = "\n" + "  ".repeat(Math.min(depth, 40));
          length += indent.length;
          output.push(indent);
        }
        if (opening) depth++;
        output.push(token === ":" ? ": " : token);
        length += token.length;
        if (length > 2_000_000 || output.length > 250_000) return undefined;
      }
    }
    return output.join("");
  } catch {
    return undefined;
  }
}

// Bound rows and columns while scanning, before a delimiter-heavy file can
// allocate an unbounded matrix or flood a native view with cells.
export function repositoryTable(path: string, content: string) {
  const delimiter = /\.tsv$/i.test(path) ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let truncated = false;
  let offset = content.startsWith("\uFEFF") ? 1 : 0;
  if (offset === content.length) return { rows, truncated };
  while (offset <= content.length) {
    if (rows.length >= 250) { truncated = true; break; }
    let field = "";
    if (content[offset] === '"') {
      offset++;
      while (true) {
        const end = content.indexOf('"', offset);
        if (end < 0) return undefined;
        field += content.slice(offset, end);
        offset = end + 1;
        if (content[offset] !== '"') break;
        field += '"';
        offset++;
      }
    } else {
      const start = offset;
      while (offset < content.length && content[offset] !== delimiter && content[offset] !== "\r" && content[offset] !== "\n") offset++;
      field = content.slice(start, offset);
    }
    if (row.length < 40) row.push(field);
    else truncated = true;
    const separator = content[offset++];
    if (separator === delimiter) continue;
    if (separator !== undefined && separator !== "\r" && separator !== "\n") return undefined;
    rows.push(row);
    row = [];
    if (separator === "\r" && content[offset] === "\n") offset++;
    if (offset >= content.length) break;
  }
  return { rows, truncated };
}
