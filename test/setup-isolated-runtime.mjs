import "./isolated-runtime-environment.js";
import net from "node:net";
import process from "node:process";

/**
 * Sandbox preflight. Most suites bind and dial 127.0.0.1 (control-plane HTTP, websockets, the
 * node-agent IPC bridge). When the host denies loopback, that shows up as a per-test timeout
 * minutes later, which reads like a product regression rather than a missing permission. Probe
 * once, up front, and abort with an actionable message instead of letting tests hang.
 */
async function assertLoopbackAvailable() {
  const server = net.createServer();
  try {
    const port = await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
    await new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    });
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(() => resolve()));
  }
}

try {
  await assertLoopbackAvailable();
} catch (error) {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "UNKNOWN";
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(
    `[test preflight] 127.0.0.1 loopback is unavailable (${code}: ${message}).\n`
    + "[test preflight] This suite needs loopback for its HTTP/WebSocket/IPC fixtures. Grant the test\n"
    + "[test preflight] process network access (or run it outside the sandbox) and rerun; it fails here\n"
    + "[test preflight] instead of timing out per test.\n",
  );
  process.exit(1);
}
