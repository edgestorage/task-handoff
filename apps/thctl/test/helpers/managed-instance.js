import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  THCTL_INSTANCE_BROKER_HTTP_PATH,
  THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV,
  THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
  THCTL_INSTANCE_CLI_ENDPOINT_ENV,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import { CliProfileStore } from "../../src/config.ts";

export const MANAGED_ENDPOINT = "http://127.0.0.1:4321";
export const MANAGED_CREDENTIAL = "i".repeat(43);

export function managedContext(fake, requests, options = {}) {
  const endpoint = options.endpoint ?? MANAGED_ENDPOINT;
  const env = {
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: endpoint,
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: MANAGED_CREDENTIAL,
    ...(options.controlPlaneId
      ? { [THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV]: options.controlPlaneId }
      : {}),
  };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    requests.push({ url: url.toString(), init });
    if (url.origin !== endpoint) {
      return Response.json({ error: { code: "CLI_INSTANCE_ROUTE_ESCAPE", message: url.toString() } }, { status: 403 });
    }
    if (url.pathname !== THCTL_INSTANCE_BROKER_HTTP_PATH) {
      return Response.json({ error: { code: "NOT_FOUND", message: `${url.pathname} not found` } }, { status: 404 });
    }
    const forwarded = JSON.parse(String(init.body));
    const headers = new Headers(forwarded.headers);
    const body = forwarded.bodyBase64 ? Buffer.from(forwarded.bodyBase64, "base64") : undefined;
    return await fake.fetchImpl(new URL(forwarded.path, endpoint).toString(), {
      method: forwarded.method,
      headers,
      ...(body ? { body } : {}),
    });
  };
  return {
    env,
    fetchImpl,
    yes: false,
    store: new CliProfileStore(fs.mkdtempSync(path.join(os.tmpdir(), options.prefix ?? "thctl-managed-"))),
  };
}
