import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listExtractedFiles } from "@task-handoff/runtime-shared/archive-artifact";
import type { AssistantProfileSkill } from "./schema.ts";

export function sha256(value: Uint8Array | string) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function sha256File(filePath: string) {
  return sha256(fs.readFileSync(filePath));
}

export function composeAssistantPrompt(root: string, promptFiles: string[]) {
  const contents = promptFiles.map((relativePath) => {
    const absolutePath = path.resolve(root, ...relativePath.split("/"));
    return fs.readFileSync(absolutePath, "utf8").replace(/\s+$/, "");
  });
  return `${contents.join("\n\n")}\n`;
}

export function skillFiles(root: string, skill: Pick<AssistantProfileSkill, "name" | "path">) {
  const skillRoot = path.resolve(root, ...skill.path.split("/"));
  return listExtractedFiles(skillRoot).map((relativePath) => ({
    relativePath,
    absolutePath: path.join(skillRoot, ...relativePath.split("/")),
  }));
}

export function skillDigest(root: string, skill: Pick<AssistantProfileSkill, "name" | "path">) {
  const files = skillFiles(root, skill).map((file) => ({
    path: file.relativePath,
    sha256: sha256File(file.absolutePath),
  }));
  return sha256(JSON.stringify(files));
}
