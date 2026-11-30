#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command, Option } from "commander";
import { create } from "tar";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const program = new Command()
  .name("build-assistant-profile")
  .description("Validate the bundled TH Assistant profile, refresh its digests, and build the signed-distribution bundle.")
  .option("--source <dir>", "assistant profile source directory", path.join(root, "packages/node-agent/assistant-profile"))
  .option("--out <dir>", "distribution output directory", path.join(root, "release/assistant-profile/v1"))
  .addOption(new Option("--base-url <url>", "public distribution directory").default("https://images.thandoff.com/assistant-skills/v1"))
  .parse(process.argv);
const options = program.opts();
const sourceDir = path.resolve(options.source);
const outputDir = path.resolve(options.out);
const baseUrl = String(options.baseUrl).replace(/\/+$/, "");
const manifestPath = path.join(sourceDir, "profile.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
if (manifest.profileId !== "th-assistant" || manifest.schemaVersion !== 1) {
  throw new Error("The assistant profile manifest has an unsupported identity or schema version.");
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function walkFiles(directory, current = directory) {
  const stat = fs.lstatSync(current);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Profile path must be a real directory: ${current}`);
  const files = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name);
    const relative = path.relative(directory, absolute).split(path.sep).join("/");
    const child = fs.lstatSync(absolute);
    if (child.isSymbolicLink()) throw new Error(`Profile contains a symbolic link: ${absolute}`);
    if (child.isDirectory()) files.push(...walkFiles(directory, absolute));
    else if (child.isFile()) files.push(relative);
    else throw new Error(`Profile contains an unsupported file type: ${absolute}`);
  }
  return files.sort();
}

function composePrompt(promptFiles) {
  const contents = promptFiles.map((relativePath) => {
    const absolute = path.resolve(sourceDir, ...relativePath.split("/"));
    return fs.readFileSync(absolute, "utf8").replace(/\s+$/, "");
  });
  return `${contents.join("\n\n")}\n`;
}

function skillDigest(skill) {
  const skillRoot = path.resolve(sourceDir, ...skill.path.split("/"));
  const files = walkFiles(skillRoot).map((relative) => ({
    path: relative,
    sha256: sha256(fs.readFileSync(path.join(skillRoot, ...relative.split("/")))),
  }));
  return sha256(JSON.stringify(files));
}

const prompt = composePrompt(manifest.promptFiles);
manifest.promptSha256 = sha256(prompt);
for (const skill of manifest.skills) {
  if (skill.path !== `skills/${skill.name}`) throw new Error(`Invalid skill path for ${skill.name}: ${skill.path}`);
  skill.sha256 = skillDigest(skill);
}
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

const staging = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-assistant-profile-"));
try {
  const profileRoot = path.join(staging, "profile");
  for (const promptFile of manifest.promptFiles) {
    const destination = path.join(profileRoot, ...promptFile.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(sourceDir, ...promptFile.split("/")), destination);
  }
  for (const skill of manifest.skills) {
    const source = path.join(sourceDir, ...skill.path.split("/"));
    const destination = path.join(profileRoot, "skills", skill.name);
    fs.mkdirSync(destination, { recursive: true });
    for (const relative of walkFiles(source)) {
      const target = path.join(destination, ...relative.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(source, ...relative.split("/")), target);
    }
  }
  const bundleDir = path.join(outputDir, "profiles", manifest.profileVersion);
  fs.mkdirSync(bundleDir, { recursive: true });
  const bundlePath = path.join(bundleDir, "profile.tar.gz");
  await create({ cwd: staging, file: bundlePath, gzip: true, portable: true, noMtime: true }, ["profile"]);
  const bundle = fs.readFileSync(bundlePath);
  const remoteManifest = {
    ...manifest,
    bundle: {
      url: `${baseUrl}/profiles/${manifest.profileVersion}/profile.tar.gz`,
      sha256: sha256(bundle),
      sizeBytes: bundle.byteLength,
    },
  };
  fs.writeFileSync(path.join(outputDir, "manifest.json"), `${JSON.stringify(remoteManifest, null, 2)}\n`);
  console.log(JSON.stringify({
    sourceDir,
    outputDir,
    profileVersion: manifest.profileVersion,
    promptSha256: manifest.promptSha256,
    skills: manifest.skills.map((skill) => ({ name: skill.name, sha256: skill.sha256 })),
    bundle: remoteManifest.bundle,
  }, null, 2));
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
