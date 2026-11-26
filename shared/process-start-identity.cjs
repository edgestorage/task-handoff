const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

function inspectProcessStartIdentity(pid, platform = process.platform, spawn = spawnSync) {
  if (!Number.isInteger(pid) || pid <= 0) return { status: "not-found" };
  if (platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const commandEnd = stat.lastIndexOf(")");
      if (commandEnd < 0) return { status: "unavailable" };
      const startTime = stat.slice(commandEnd + 2).trim().split(/\s+/)[19];
      return startTime
        ? { status: "found", identity: `linux:${startTime}` }
        : { status: "unavailable" };
    } catch (error) {
      return { status: error?.code === "ENOENT" ? "not-found" : "unavailable" };
    }
  }
  if (["darwin", "freebsd", "openbsd", "aix", "sunos"].includes(platform)) {
    const result = spawn("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 1_000 });
    if (result?.error || result?.signal) return { status: "unavailable" };
    if (result?.status === 1) return { status: "not-found" };
    if (result?.status !== 0) return { status: "unavailable" };
    const startedAt = String(result.stdout || "").trim().replace(/\s+/g, " ");
    return startedAt
      ? { status: "found", identity: `${platform}:${startedAt}` }
      : { status: "unavailable" };
  }
  if (platform === "win32") {
    // Get-Process returns nothing for an exited pid. Keep that distinct from a
    // PowerShell failure: Windows can keep an exited pid resolvable to
    // process.kill(pid, 0) while live process enumeration no longer finds it.
    const command = [
      `$process = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
      `if ($null -eq $process) { 'NOT_FOUND' }`,
      `else { try { $process.StartTime.ToUniversalTime().Ticks } catch { 'UNAVAILABLE' } }`,
    ].join("\n");
    const result = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      encoding: "utf8",
      timeout: 5_000,
    });
    if (result?.error || result?.signal) return { status: "unavailable" };
    if (result?.status !== 0) return { status: "unavailable" };
    const output = String(result.stdout || "").replace(/^\uFEFF/, "").trim();
    if (output === "NOT_FOUND") return { status: "not-found" };
    return /^\d+$/.test(output)
      ? { status: "found", identity: `win32:${output}` }
      : { status: "unavailable" };
  }
  return { status: "unavailable" };
}

function processStartIdentity(pid, platform = process.platform) {
  const inspection = inspectProcessStartIdentity(pid, platform);
  return inspection.status === "found" ? inspection.identity : undefined;
}

module.exports = { inspectProcessStartIdentity, processStartIdentity };
