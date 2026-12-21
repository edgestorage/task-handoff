import WebSocket from "ws";
import { EventConnectionRetryTimer } from "@task-handoff/runtime-shared/events/connection-retry";
import { NODE_INSTALL_CLAIM_PATH, NodeInstallChallengeSchema, NodeInstallResultSchema } from "@task-handoff/protocol/node-install-claim";
import { CLOUD_NODE_INSTALL_PATH, CloudNodeInstallChallengeSchema, CloudNodeInstallResultSchema } from "@task-handoff/cloud-contracts";
import type { NodeAgentCloudRelayClient } from "../cloud-relay/client.ts";
import type { NodeAgentIdentityService } from "./service.ts";

type InstallOptions = {
  origin?: string;
  installId?: string;
  identity: NodeAgentIdentityService;
  fingerprint(value: { nodeId: string; fingerprint: string; origin: string }): void;
  connected(): void;
  failed(): void;
};

export function startNodeInstallClaim(options: InstallOptions) {
  const claim = options.identity.prepareInstallClaim(options);
  if (!claim) return;
  return startClaim(options, claim, NODE_INSTALL_CLAIM_PATH, NodeInstallChallengeSchema, NodeInstallResultSchema);
}

export function startCloudNodeInstallClaim(options: Omit<InstallOptions, "identity"> & { relay: NodeAgentCloudRelayClient }) {
  const claim = options.relay.prepareInstallClaim(options);
  if (!claim) return;
  return startClaim(options, claim, CLOUD_NODE_INSTALL_PATH, CloudNodeInstallChallengeSchema, CloudNodeInstallResultSchema);
}

function startClaim<Challenge extends { expiresAt: string }, Result extends { status: "closed" | "approved" }>(
  options: Pick<InstallOptions, "fingerprint" | "connected" | "failed">,
  claim: { origin: string; hello: { nodeId: string }; fingerprint: string; active(): boolean; prove(challenge: Challenge): unknown;
    approve(result: Result): boolean; discard(): void },
  path: string, challengeSchema: { parse(input: unknown): Challenge }, resultSchema: { parse(input: unknown): Result },
) {
  const retry = new EventConnectionRetryTimer();
  const url = new URL(path, claim.origin);
  url.protocol = "wss:";
  let stopped = false;
  let socket: WebSocket | undefined;
  const stop = () => {
    stopped = true;
    retry.cancel();
    socket?.terminate();
  };
  const fail = () => {
    if (stopped) return;
    stop();
    options.failed();
  };
  const connect = () => {
    if (stopped || !claim.active()) return;
    const channel = new WebSocket(url, { followRedirects: false, rejectUnauthorized: true, maxPayload: 2048, handshakeTimeout: 15_000 });
    socket = channel;
    let proved = false;
    let timeout = setTimeout(() => channel.terminate(), 30_000).unref();
    const heartbeat = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => channel.terminate(), 45_000).unref();
    };
    channel.on("ping", heartbeat);
    channel.once("open", () => {
      if (!claim.active()) return stop();
      channel.send(JSON.stringify(claim.hello));
    });
    channel.on("unexpected-response", (_request, response) => { response.destroy(); fail(); });
    channel.on("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) fail();
    });
    channel.on("message", (raw, binary) => {
      if (binary || stopped) return fail();
      try {
        const value: unknown = JSON.parse(raw.toString());
        if (!proved) {
          const challenge = challengeSchema.parse(value);
          if (Date.parse(challenge.expiresAt) <= Date.now()) return fail();
          channel.send(JSON.stringify(claim.prove(challenge)));
          proved = true;
          heartbeat();
          return;
        }
        const result = resultSchema.parse(value);
        if (result.status === "closed") {
          claim.discard();
          return fail();
        }
        if (!claim.approve(result)) return fail();
        stop();
        options.connected();
      } catch {
        fail();
      }
    });
    channel.once("close", (code) => {
      clearTimeout(timeout);
      if (stopped) return;
      if (code === 1008 || code === 1009) return fail();
      retry.schedule(connect);
    });
  };
  options.fingerprint({ nodeId: claim.hello.nodeId, fingerprint: claim.fingerprint, origin: claim.origin });
  connect();
  return stop;
}
