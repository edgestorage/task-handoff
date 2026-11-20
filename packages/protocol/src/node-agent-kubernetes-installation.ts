import { z } from "zod";

/** Public release metadata only: no cluster access, business identity or credentials. */
export const NodeAgentKubernetesInstallationSchema = z.object({
  chart: z.object({ reference: z.string().regex(/^oci:\/\/[^\s]+$/), version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/) }).strip(),
  image: z.object({ repository: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9./:_-]*$/), digest: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strip(),
  architectures: z.array(z.string()).transform((values) => values.filter((value) => value === "amd64" || value === "arm64"))
    .pipe(z.array(z.enum(["amd64", "arm64"])).min(1)),
}).strip();
export type NodeAgentKubernetesInstallation = z.infer<typeof NodeAgentKubernetesInstallationSchema>;
