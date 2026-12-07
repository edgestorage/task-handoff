import { constants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AI_SESSION_MAX_ATTACHMENT_BYTES } from "@task-handoff/protocol/ai-sessions";

function imageMime(header: Buffer) {
  if (header.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (header.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(header.toString("latin1", 0, 6))) return "image/gif";
  if (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (header.toString("latin1", 0, 2) === "BM") return "image/bmp";
}

export async function openAiSessionToolImage(imagePath: string, cwd?: string) {
  try {
    if (!path.isAbsolute(imagePath)) {
      if (!cwd || !path.isAbsolute(cwd)) return;
      imagePath = `${cwd}${path.sep}${imagePath}`;
    }
    const canonical = await fs.realpath(imagePath);
    const roots = await Promise.all([cwd, os.tmpdir(), "/tmp"].map((root) =>
      root && path.isAbsolute(root) ? fs.realpath(root).catch(() => undefined) : undefined));
    if (!roots.some((root) => {
      if (!root) return false;
      const relative = path.relative(root, canonical);
      return relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    })) return;
    const expected = await fs.lstat(canonical, { bigint: true });
    if (!expected.isFile()) return;
    const file = await fs.open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let streaming = false;
    try {
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile() || stat.dev !== expected.dev || stat.ino !== expected.ino || await fs.realpath(canonical) !== canonical) return;
      if (stat.size < 12n || stat.size > AI_SESSION_MAX_ATTACHMENT_BYTES) return;
      const header = Buffer.alloc(12);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      const mime = bytesRead === header.length && imageMime(header);
      if (!mime) return;
      const size = Number(stat.size);
      const stream = file.createReadStream({ start: 0, end: size - 1 });
      streaming = true;
      return { mime, size, stream };
    } finally {
      if (!streaming) await file.close();
    }
  } catch {
    return;
  }
}
