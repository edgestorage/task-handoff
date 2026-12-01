const path = require("node:path");

function windowsDrivePath(value) {
  const match = /^\/([a-z]):(?=$|[\\/])/i.exec(value);
  if (!match) return value;
  return `${match[1]}:${value.slice(match[0].length) || "\\"}`;
}

function normalizeDesktopLocalPath(value, platform = process.platform) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!input || platform !== "win32") return input;
  return path.win32.normalize(windowsDrivePath(input));
}

module.exports = { normalizeDesktopLocalPath };
