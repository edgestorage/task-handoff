import { aiSessionDiffLineCounts, type AiSessionFileChangeTotals } from "@task-handoff/protocol/ai-sessions";

const commandMaxBytes = 4 * 1024;
const fileMaxBytes = 32 * 1024;
const outputMaxUnits = 1_000_000;

export class ActivityOutputStream {
  private value = "";
  private truncated = false;

  constructor(initial = "") {
    const preview = boundedActivityOutput(initial, "reasoning");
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
    if (this.value.length + delta.length <= outputMaxUnits) {
      this.value += delta;
      return { kind: "delta" as const, delta };
    }
    this.truncated = true;
    this.value += utf16Prefix(delta, outputMaxUnits - this.value.length);
    return { kind: "replacement" as const, output: this.value, outputTruncated: true };
  }
}

export function boundedActivityOutput(value: string | undefined, activityKind: string): { output?: string; outputTruncated?: boolean; fileChangeTotals?: AiSessionFileChangeTotals } {
  if (value === undefined) return {};
  const limit = activityKind === "commandExecution" ? commandMaxBytes
    : activityKind === "fileChange" || activityKind === "fileRead" ? fileMaxBytes : undefined;
  if (limit === undefined) {
    return value.length <= outputMaxUnits ? { output: value } : { output: utf16Prefix(value, outputMaxUnits), outputTruncated: true };
  }
  if (Buffer.byteLength(value) <= limit) return { output: value };
  if (activityKind === "fileChange") {
    const preview = fileChangePreview(value);
    if (preview) return { ...preview, outputTruncated: true };
  }
  const prefix = Buffer.alloc(limit);
  const written = prefix.write(value);
  const result = { output: prefix.toString("utf8", 0, written), outputTruncated: true };
  return activityKind === "fileChange" && /(^|\n)(?:@@ |\+[^+]|-[^-])/.test(value)
    ? { ...result, fileChangeTotals: aiSessionDiffLineCounts(value) } : result;
}

function utf16Prefix(value: string, units: number) {
  const last = value.charCodeAt(units - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? units - 1 : units);
}

function fileChangePreview(value: string) {
  let changes: unknown;
  try { changes = JSON.parse(value); } catch { return undefined; }
  if (!Array.isArray(changes) || !changes.length) return undefined;
  const first = changes[0];
  if (typeof (first?.path ?? first?.filePath ?? first?.relativePath) !== "string") return undefined;
  const fileChangeTotals = { additions: 0, deletions: 0 };
  for (const change of changes) {
    const kind = change?.kind?.type ?? change?.kind ?? change?.type;
    const diff = change?.diff ?? change?.patch ?? change?.kind?.unified_diff ?? change?.kind?.unifiedDiff ?? change?.kind?.content;
    if (typeof diff !== "string" || !diff) continue;
    if ((kind === "add" || kind === "delete") && !diff.startsWith("@@ ")) {
      const count = diff.split("\n").length - Number(diff.endsWith("\n"));
      fileChangeTotals[kind === "add" ? "additions" : "deletions"] += count;
    } else {
      const counts = aiSessionDiffLineCounts(diff);
      fileChangeTotals.additions += counts.additions;
      fileChangeTotals.deletions += counts.deletions;
    }
  }
  const entries: string[] = [];
  let remaining = fileMaxBytes - 2;
  for (const change of changes) {
    if (entries.length) remaining -= 1;
    const entry = JSON.stringify(change);
    const size = Buffer.byteLength(entry);
    if (size <= remaining) {
      entries.push(entry);
      remaining -= size;
      continue;
    }
    const field = typeof change?.diff === "string" ? "diff" : "patch";
    const diff = change?.[field];
    if (typeof diff !== "string") break;
    change[field] = "";
    remaining -= Buffer.byteLength(JSON.stringify(change));
    if (remaining < 0) break;
    let end = 0;
    for (const character of diff) {
      remaining -= Buffer.byteLength(JSON.stringify(character)) - 2;
      if (remaining < 0) break;
      end += character.length;
    }
    change[field] = diff.slice(0, end);
    entries.push(JSON.stringify(change));
    break;
  }
  return { output: `[${entries.join(",")}]`, fileChangeTotals };
}
