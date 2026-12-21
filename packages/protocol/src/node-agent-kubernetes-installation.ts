import { z } from "zod";
import type { NodeInstallTarget } from "./control-plane.ts";

/** Public release metadata only: no cluster access, business identity or credentials. */
export const NodeAgentKubernetesInstallationSchema = z.object({
  chart: z.object({
    reference: z.string().regex(/^oci:\/\/[^\s]+$/),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
    imagePinned: z.boolean().optional(),
    managedDeployment: z.boolean().optional(),
    directInstallClaim: z.boolean().optional(),
    cloudInstallClaim: z.boolean().optional(),
  }).strip(),
  image: z.object({ repository: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9./:_-]*$/), digest: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strip(),
  architectures: z.array(z.string()).transform((values) => values.filter((value) => value === "amd64" || value === "arm64"))
    .pipe(z.array(z.enum(["amd64", "arm64"])).min(1)),
}).strip();
export type NodeAgentKubernetesInstallation = z.infer<typeof NodeAgentKubernetesInstallationSchema>;

export function supportsKubernetesInstallClaim(release: NodeAgentKubernetesInstallation | null | undefined, target: NodeInstallTarget) {
  if (release?.chart.managedDeployment !== true || release.chart.imagePinned !== true) return false;
  return target === "cloud" ? release.chart.cloudInstallClaim === true : target === "direct" && release.chart.directInstallClaim === true;
}
