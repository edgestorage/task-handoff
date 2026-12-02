import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NO_ASM_MARKERS = [
  "Failed to compile NASM files, not using any assembly.",
  "NASM compilation disabled by environment variable.",
];

export function inspectOpenH264Assembly(targetDirArg, options = {}) {
  const allowNoAsm = options.allowNoAsm ?? false;
  const requireAsm = options.requireAsm ?? (process.arch === "x64" && !allowNoAsm);
  const targetDir = resolve(targetDirArg);
  const buildRoot = join(targetDir, "build");
  const problems = [];

  if (process.env.OPENH264_NO_ASM) {
    problems.push("OPENH264_NO_ASM is set; release builds must compile OpenH264 with NASM assembly.");
  }
  if (!existsSync(buildRoot)) {
    return { ok: false, problems: [`OpenH264 build directory not found: ${buildRoot}`], archives: [] };
  }

  const buildDirs = readdirSync(buildRoot).filter((name) => name.startsWith("openh264-sys2-"));
  if (buildDirs.length === 0) {
    return { ok: false, problems: [`No openh264-sys2 build directory found under ${buildRoot}.`], archives: [] };
  }

  for (const name of buildDirs) {
    const outputPath = join(buildRoot, name, "output");
    if (!existsSync(outputPath)) continue;
    const output = readFileSync(outputPath, "utf8");
    if (NO_ASM_MARKERS.some((marker) => output.includes(marker))) {
      problems.push(`OpenH264 fell back to C/C++ without NASM (${outputPath}).`);
    }
  }

  const archives = buildDirs
    .map((name) => join(buildRoot, name, "out", "libopenh264_common.a"))
    .filter((path) => existsSync(path));

  if (archives.length === 0) {
    problems.push(`No OpenH264 common archive found under ${buildRoot}; the component build is incomplete.`);
  } else if (requireAsm) {
    const newestArchive = archives.sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0];
    if (!readFileSync(newestArchive).includes(Buffer.from("cpuid.o"))) {
      problems.push(`OpenH264 was built without NASM assembly (${newestArchive} is missing the cpuid.o assembly object).`);
    }
  }

  return { ok: problems.length === 0, problems, archives };
}

function main() {
  const args = process.argv.slice(2);
  const targetDirArg = args.find((arg) => !arg.startsWith("--"));
  if (!targetDirArg) {
    console.error("usage: node scripts/verify-openh264-assembly.mjs <cargo-target-release-dir> [--allow-no-asm]");
    process.exit(2);
  }

  const result = inspectOpenH264Assembly(targetDirArg, { allowNoAsm: args.includes("--allow-no-asm") });
  if (!result.ok) {
    for (const problem of result.problems) {
      console.error(`::error::${problem}`);
    }
    console.error('Install NASM 2.16+ (Windows: choco install nasm; macOS: brew install nasm; Debian/Ubuntu: apt-get install nasm), put it on PATH, then run "cargo clean -p openh264-sys2 --release" and rebuild.');
    process.exit(1);
  }
  console.log(`OpenH264 assembly check passed: ${result.archives.length} archive(s), host arch ${process.arch}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
