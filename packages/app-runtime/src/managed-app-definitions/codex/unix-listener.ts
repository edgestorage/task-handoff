import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { processStartIdentity } from "@task-handoff/core/core/process-singleton-lock";

const STOP_TIMEOUT_MS = 750;
const KILL_TIMEOUT_MS = 1_000;
const SLEEP = new Int32Array(new SharedArrayBuffer(4));

type Owner = { pid: number; start: string; socket: string; inode?: string };

function disappeared(error: unknown) {
  return ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "");
}

function stat(target: string) {
  return fs.lstatSync(target, { throwIfNoEntry: false });
}

function linuxSocketInode(socket: string) {
  const inodes = new Set<string>();
  for (const line of fs.readFileSync("/proc/net/unix", "utf8").split("\n")) {
    const match = /^\S+\s+\S+\s+\S+\s+00010000\s+0001\s+01\s+(\d+)\s+(.*)$/.exec(line);
    if (match?.[2] === socket) inodes.add(match[1]);
  }
  if (inodes.size > 1) throw new Error(`More than one listener inode for ${socket}.`);
  return inodes.values().next().value;
}

function linuxOwners(socket: string, uid: number) {
  const inode = linuxSocketInode(socket);
  if (!inode) return [];
  const owners: number[] = [];
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const directory = `/proc/${entry}`;
    if (stat(directory)?.uid !== uid) continue;
    try {
      const descriptors = fs.readdirSync(`${directory}/fd`);
      if (descriptors.some((descriptor) => {
        try {
          return fs.readlinkSync(`${directory}/fd/${descriptor}`) === `socket:[${inode}]`;
        } catch (error) {
          if (disappeared(error)) return false;
          throw error;
        }
      })) owners.push(Number(entry));
    } catch (error) {
      if (!disappeared(error) && !["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  const current = linuxSocketInode(socket);
  if (!current) return [];
  if (current !== inode) throw new Error(`Listener changed while inspecting ${socket}.`);
  return owners.map((pid) => ({ pid, inode }));
}

function macOwners(socket: string, uid: number) {
  const result = spawnSync("/usr/sbin/lsof", ["-nP", "-S2", "-a", "-u", String(uid), "-U", "-F0pfn"], {
    encoding: "utf8", timeout: 3_000, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && (result.status !== 1 || result.stdout || result.stderr)) {
    throw new Error(`lsof could not inspect ${socket}.`);
  }
  const owners = new Set<number>();
  let pid = 0;
  for (const entry of result.stdout.split("\0")) {
    const value = entry.replace(/^\n/, "");
    if (value.startsWith("p")) pid = Number(value.slice(1));
    if (pid > 0 && value === `n${socket}`) owners.add(pid);
  }
  return [...owners].map((pid) => ({ pid, inode: undefined }));
}

function socketConnectable(socket: string) {
  const script = [
    "const net=require('node:net');",
    "const client=net.connect(process.argv[1]);",
    "client.setTimeout(250,()=>process.exit(1));",
    "client.once('connect',()=>{client.destroy();process.exit(0)});",
    "client.once('error',()=>process.exit(1));",
  ].join("");
  return spawnSync(process.execPath, ["-e", script, socket], {
    stdio: "ignore",
    timeout: 1_000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  }).status === 0;
}

function matchingOwner(sockets: string[], uid: number): Owner | undefined {
  const matches = sockets.flatMap((socket) => {
    const info = stat(socket);
    if (!info) return [];
    if (!info.isSocket() || info.uid !== uid) throw new Error(`Unsafe socket file at ${socket}.`);
    const owners = process.platform === "linux" ? linuxOwners(socket, uid) : macOwners(socket, uid);
    return owners.map(({ pid, inode }) => ({ socket, pid, inode, start: processStartIdentity(pid) }));
  });
  if (!matches.length) {
    const ambiguous = sockets.find((socket) => stat(socket)?.isSocket() && socketConnectable(socket));
    if (ambiguous) throw new Error(`Cannot identify the listener for ${ambiguous}.`);
    return undefined;
  }
  const [match] = matches;
  if (matches.length !== 1 || !match.start || match.pid === process.pid || match.pid <= 1) {
    throw new Error(`Cannot confirm the listener for ${match.socket}.`);
  }
  return { ...match, start: match.start };
}

function confirmOwner(sockets: string[], uid: number, owner: Owner) {
  const current = matchingOwner(sockets, uid);
  if (!current) return false;
  if (current.pid !== owner.pid || current.start !== owner.start || current.socket !== owner.socket || current.inode !== owner.inode) {
    throw new Error(`Listener changed while reclaiming ${owner.socket}.`);
  }
  return true;
}

function signalOwner(sockets: string[], uid: number, owner: Owner, signal: NodeJS.Signals) {
  if (!confirmOwner(sockets, uid, owner)) return;
  try {
    process.kill(owner.pid, signal);
  } catch (error) {
    if (!disappeared(error)) throw error;
  }
}

function waitForRelease(sockets: string[], uid: number, owner: Owner, timeout: number) {
  const deadline = performance.now() + timeout;
  while (confirmOwner(sockets, uid, owner)) {
    if (performance.now() >= deadline) return false;
    Atomics.wait(SLEEP, 0, 0, 50);
  }
  return true;
}

function removeIfUnchanged(target: string, expected: fs.Stats) {
  const current = stat(target);
  if (!current) return;
  if (current.ino !== expected.ino || current.dev !== expected.dev) {
    throw new Error(`Socket path changed while reclaiming ${target}.`);
  }
  try {
    fs.unlinkSync(target);
  } catch (error) {
    if (!disappeared(error)) throw error;
  }
}

function removeStaleBacking(backing: string, uid: number, expected: fs.Stats | undefined) {
  const current = stat(backing);
  if (!current) return;
  if (!expected || current.ino !== expected.ino || current.dev !== expected.dev) {
    throw new Error(`Socket path changed while reclaiming ${backing}.`);
  }
  if (!current.isSocket() || current.uid !== uid) throw new Error(`Unsafe socket file at ${backing}.`);
  removeIfUnchanged(backing, current);
}

export function prepareCodexUnixSocket(socketPath: string) {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    fs.rmSync(socketPath, { force: true });
    return;
  }
  const uid = process.geteuid!();
  const directory = fs.realpathSync(path.dirname(socketPath));
  const parent = fs.statSync(directory);
  if (parent.uid !== uid || (parent.mode & 0o022) !== 0) throw new Error(`Unsafe Codex socket directory: ${directory}.`);
  const alias = path.join(directory, path.basename(socketPath));
  const daemonDir = path.join(fs.realpathSync("/tmp"), `codex-daemon-${uid}`);
  const backing = path.join(daemonDir, createHash("sha256").update(alias).digest("hex"));
  const daemon = stat(daemonDir);
  if (daemon && (!daemon.isDirectory() || daemon.uid !== uid || (daemon.mode & 0o777) !== 0o700)) {
    throw new Error(`Unsafe Codex socket directory: ${daemonDir}.`);
  }
  const backingEntry = stat(backing);
  const entry = stat(alias);
  if (entry?.isDirectory()) throw new Error(`Unsafe Codex socket path at ${alias}.`);
  if (entry?.isSymbolicLink() && fs.readlinkSync(alias) !== backing) throw new Error(`Unexpected Codex socket link at ${alias}.`);
  const sockets = entry?.isSocket() ? [backing, alias] : [backing];
  const owner = matchingOwner(sockets, uid);
  if (owner) {
    signalOwner(sockets, uid, owner, "SIGTERM");
    if (!waitForRelease(sockets, uid, owner, STOP_TIMEOUT_MS)) {
      signalOwner(sockets, uid, owner, "SIGKILL");
      if (!waitForRelease(sockets, uid, owner, KILL_TIMEOUT_MS)) throw new Error(`Listener did not release ${owner.socket}.`);
    }
  }
  if (entry) removeIfUnchanged(alias, entry);
  else if (stat(alias)) throw new Error(`Socket path changed while reclaiming ${alias}.`);
  removeStaleBacking(backing, uid, backingEntry);
}
