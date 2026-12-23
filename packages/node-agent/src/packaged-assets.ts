import path from "node:path";

export function packagedAssetCandidates(moduleDir: string, directory: string) {
  const runtimeRoot = path.dirname(moduleDir);
  if (path.basename(runtimeRoot) === "app.asar") {
    return [path.join(`${runtimeRoot}.unpacked`, directory)];
  }
  return ["../../../..", "..", "../.."].map((relative) => path.resolve(moduleDir, relative, directory));
}
