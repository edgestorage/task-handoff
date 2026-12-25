const maxBytes = 1024;

export class ActivityOutputStream {
  private value = "";
  private truncated = false;

  constructor(initial = "") {
    const preview = boundedActivityOutput(initial);
    this.value = preview.output ?? "";
    this.truncated = Boolean(preview.outputTruncated);
  }

  previewAheadOf(snapshot: ActivityOutputStream) {
    if (snapshot.truncated || !this.value.startsWith(snapshot.value)) return;
    if (!this.truncated && this.value === snapshot.value) return;
    return { output: this.value, outputTruncated: this.truncated || undefined };
  }

  append(delta: string) {
    if (this.truncated) return { kind: "ignored" as const };
    if (Buffer.byteLength(this.value) + Buffer.byteLength(delta) <= maxBytes) {
      this.value += delta;
      return { kind: "delta" as const, delta };
    }
    this.truncated = true;
    const output = boundedActivityOutput(this.value + delta.slice(0, maxBytes + 1));
    this.value = output.output ?? "";
    return { kind: "replacement" as const, ...output };
  }
}

export function boundedActivityOutput(value: string | undefined, activityKind?: string): { output?: string; outputTruncated?: boolean } {
  if (value === undefined) return {};
  if (Buffer.byteLength(value) <= maxBytes) return { output: value };
  if (activityKind === "fileChange") {
    const output = fileChangePreview(value);
    if (output !== undefined) return { output, outputTruncated: true };
  }
  const prefix = Buffer.alloc(maxBytes);
  const written = prefix.write(value);
  return { output: prefix.toString("utf8", 0, written), outputTruncated: true };
}

function fileChangePreview(value: string) {
  let changes: unknown;
  try { changes = JSON.parse(value); } catch { return undefined; }
  if (!Array.isArray(changes) || !changes.length || typeof changes[0]?.path !== "string") return undefined;
  const entries: string[] = [];
  let remaining = maxBytes - 2;
  for (const change of changes) {
    if (entries.length) remaining -= 1;
    const entry = JSON.stringify(change);
    const size = Buffer.byteLength(entry);
    if (size <= remaining) {
      entries.push(entry);
      remaining -= size;
      continue;
    }
    const diff = change?.diff;
    if (typeof diff !== "string") break;
    change.diff = "";
    remaining -= Buffer.byteLength(JSON.stringify(change));
    if (remaining < 0) break;
    let end = 0;
    for (const character of diff) {
      remaining -= Buffer.byteLength(JSON.stringify(character)) - 2;
      if (remaining < 0) break;
      end += character.length;
    }
    change.diff = diff.slice(0, end);
    entries.push(JSON.stringify(change));
    break;
  }
  return `[${entries.join(",")}]`;
}
