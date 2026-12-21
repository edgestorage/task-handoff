import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import type { NodeInstallChallenge, NodeInstallHello, NodeInstallProof } from "@task-handoff/protocol/node-install-claim";

export function newNodeInstallIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
  };
}

export function nodeInstallFingerprint(publicKey: string) {
  return `sha256:${createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("base64url")}`;
}

type Transcript = { origin: string; hello: NodeInstallHello; challenge: NodeInstallChallenge };
type Pairing = Omit<NodeInstallProof, "signature">;

function signedMessage({ origin, hello, challenge }: Transcript, pairing: Pairing) {
  return Buffer.from(JSON.stringify([
    "task-handoff:direct-node-install", origin, hello.installId, hello.nodeId, hello.publicKey,
    challenge.sessionId, challenge.nonce, challenge.expiresAt, pairing.keyId, pairing.secret, pairing.pairedAt,
  ]));
}

export function signNodeInstallProof(transcript: Transcript, pairing: Pairing, privateKey: string): NodeInstallProof {
  const key = createPrivateKey({ format: "der", type: "pkcs8", key: Buffer.from(privateKey, "base64url") });
  const signature = sign(null, signedMessage(transcript, pairing), key).toString("base64url");
  return { keyId: pairing.keyId, secret: pairing.secret, pairedAt: pairing.pairedAt, signature };
}

export function verifyNodeInstallProof(transcript: Transcript, proof: NodeInstallProof) {
  try {
    const encoded = transcript.hello.publicKey;
    const key = createPublicKey({ format: "der", type: "spki", key: Buffer.from(encoded, "base64url") });
    const signature = Buffer.from(proof.signature, "base64url");
    return key.asymmetricKeyType === "ed25519" && key.export({ format: "der", type: "spki" }).toString("base64url") === encoded
      && signature.toString("base64url") === proof.signature && verify(null, signedMessage(transcript, proof), key, signature);
  } catch {
    return false;
  }
}
