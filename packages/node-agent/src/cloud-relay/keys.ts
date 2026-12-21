import crypto from "node:crypto";
import type { NodeAgentCloudRelayBinding } from "./types.ts";

export function generateRelayKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ format: "jwk" }).x!,
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
  };
}

export function relayKeySigner(binding: Pick<NodeAgentCloudRelayBinding, "relayPrivateKey" | "relayPublicKey">) {
  const key = crypto.createPrivateKey({ key: Buffer.from(binding.relayPrivateKey, "base64url"), format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== "ed25519" || crypto.createPublicKey(key).export({ format: "jwk" }).x !== binding.relayPublicKey) {
    throw new Error("Cloud relay identity does not match its public key.");
  }
  return {
    publicKey: binding.relayPublicKey,
    sign(input: string) {
      return crypto.sign(null, Buffer.from(input), key).toString("base64url");
    },
  };
}
