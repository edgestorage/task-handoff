import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

export function isWindowsInterpreter(executable: string) {
  return process.platform === "win32" && /^cmd(?:\.exe)?$/i.test(path.win32.basename(executable));
}

export function consoleDecoder(codePage: number) {
  const labels: Record<number, string> = { 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 54936: "gb18030" };
  try {
    return new TextDecoder(labels[codePage] ?? `windows-${codePage}`);
  } catch {
    return undefined;
  }
}

function activeConsoleDecoder() {
  const command = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
  const result = spawnSync(command, ["/d", "/c", "chcp"], { windowsHide: true, timeout: 1500 });
  const page = result.stdout?.toString("latin1").match(/(\d+)\s*$/)?.[1];
  return page ? consoleDecoder(Number(page)) : undefined;
}

export class CommandOutputDecoder {
  private readonly utf8 = new StringDecoder("utf8");
  private readonly windowsText: boolean;
  private readonly resolve: typeof activeConsoleDecoder;
  private readonly pending: Buffer[] = [];
  private pendingBytes = 0;
  private legacy?: TextDecoder | null;
  private longRecord?: TextDecoder;

  constructor(windowsText: boolean, resolve = activeConsoleDecoder) {
    this.windowsText = windowsText;
    this.resolve = resolve;
  }

  private record(chunk: Buffer, complete: boolean) {
    const bytes = this.pendingBytes ? Buffer.concat([...this.pending, chunk]) : chunk;
    this.pending.length = 0;
    this.pendingBytes = 0;
    if (this.longRecord) {
      const text = this.longRecord.decode(bytes, { stream: !complete });
      if (complete) this.longRecord = undefined;
      return text;
    }
    if (isUtf8(bytes)) return bytes.toString("utf8");
    if (!complete) {
      for (let count = 1; count <= 3; count++) {
        const prefix = bytes.subarray(0, -count);
        if (!isUtf8(prefix)) continue;
        const suffix = bytes.subarray(-count);
        const decoder = new StringDecoder("utf8");
        if (decoder.write(suffix) !== "") break;
        this.pending.push(suffix);
        this.pendingBytes = count;
        return prefix.toString("utf8");
      }
    }
    if (this.legacy === undefined) this.legacy = this.resolve() ?? null;
    const decoder = this.legacy ?? new TextDecoder();
    if (!complete) this.longRecord = decoder;
    return decoder.decode(bytes, { stream: !complete });
  }

  write(chunk: Buffer) {
    if (!this.windowsText) return this.utf8.write(chunk);
    let start = 0;
    let text = "";
    for (let index = 0; index < chunk.length; index++) {
      if (chunk[index] === 10 || chunk[index] === 13) {
        text += this.record(chunk.subarray(start, index + 1), true);
        start = index + 1;
      }
    }
    const tail = chunk.subarray(start);
    if (this.longRecord || this.pendingBytes + tail.length >= 64 * 1024) {
      text += this.record(tail, false);
    } else if (tail.length) {
      this.pending.push(tail);
      this.pendingBytes += tail.length;
    }
    return text;
  }

  end() {
    return this.windowsText ? this.record(Buffer.alloc(0), true) : this.utf8.end();
  }
}

export function decodeCommandOutput(bytes: Buffer, windowsText: boolean) {
  if (!windowsText || isUtf8(bytes)) return bytes.toString("utf8");
  const decoder = new CommandOutputDecoder(true);
  return decoder.write(bytes) + decoder.end();
}
