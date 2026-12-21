import { z } from "zod";

const identifier = z.string().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
const encoded = z.string().regex(/^[A-Za-z0-9_-]+$/);
export const NODE_INSTALL_CLAIM_PATH = "/api/node-install/claim";
export const NodeInstallResultSchema = z.object({ status: z.enum(["approved", "closed"]) });

export const NodeInstallOriginSchema = z.string().max(2048).transform((value, context) => {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || (value !== url.origin && value !== `${url.origin}/`)) {
    context.addIssue({ code: "custom", message: "A canonical HTTPS origin is required." });
    return z.NEVER;
  }
  return url.origin;
});

export const NodeInstallHelloSchema = z.object({
  installId: identifier,
  nodeId: identifier,
  publicKey: encoded.length(59),
});
export const NodeInstallChallengeSchema = z.object({
  sessionId: identifier,
  nonce: encoded.length(43),
  expiresAt: z.string().datetime(),
});
export const NodeInstallProofSchema = z.object({
  keyId: identifier,
  secret: encoded.min(32).max(256),
  pairedAt: z.string().datetime(),
  signature: encoded.length(86),
});
export type NodeInstallHello = z.infer<typeof NodeInstallHelloSchema>;
export type NodeInstallChallenge = z.infer<typeof NodeInstallChallengeSchema>;
export type NodeInstallProof = z.infer<typeof NodeInstallProofSchema>;
