import type { NodeAgentKubernetesInstallation } from "@task-handoff/protocol/control-plane";
import { shellQuote } from "./nodeAgentInstallCommand.ts";

export type HelmInstallSettings = {
  release: string; namespace: string; workloadNamespace: string; storageClassName: string;
  agentCapacity?: string; instanceCapacity?: string; existingClaim?: string; imagePullSecrets?: string; nodeSelector?: string;
  requestCpu?: string; requestMemory?: string; limitCpu?: string; limitMemory?: string;
};
export function createHelmInstallSettings(): HelmInstallSettings {
  return { release: 'taskhandoff', namespace: 'taskhandoff-system', workloadNamespace: 'taskhandoff-workloads', storageClassName: '' };
}
const dns = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
const dnsSubdomain = (value: string) => value.length <= 253 && value.split('.').every((part) => part.length <= 63 && dns.test(part));
const quantity = (value: string) => /^(?:\d+(?:\.\d+)?|\.\d+)(?:[KMGTPE]i?|m)?$/.test(value) && Number.parseFloat(value) > 0;
const names = (value = '') => value.split(/[\s,]+/).filter(Boolean);
function selectors(value = '') {
  const result: Record<string, string> = Object.create(null);
  for (const item of names(value)) {
    const parts = item.split('=');
    const [prefix, name] = parts[0].includes('/') ? parts[0].split('/') : ['', parts[0]];
    const label = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;
    if (parts.length !== 2 || parts[0].split('/').length > 2 || (prefix && !dnsSubdomain(prefix)) || !label.test(name ?? '')
      || (parts[1] && !label.test(parts[1])) || Object.hasOwn(result, parts[0])) return undefined;
    result[parts[0]] = parts[1];
  }
  return result;
}
export function helmInstallErrors(input: HelmInstallSettings, architectures: readonly string[] = ['amd64', 'arm64']) {
  const errors: Partial<Record<keyof HelmInstallSettings, 'nameInvalid' | 'namespaceConflict' | 'capacityInvalid' | 'selectorInvalid'>> = {};
  if (input.release.length > 53 || !dns.test(input.release)) errors.release = 'nameInvalid';
  for (const key of ['namespace', 'workloadNamespace'] as const) {
    if (input[key].length > 63 || !dns.test(input[key])) errors[key] = 'nameInvalid';
  }
  if (input.namespace === input.workloadNamespace) errors.workloadNamespace = 'namespaceConflict';
  if (!dnsSubdomain(input.storageClassName)) errors.storageClassName = 'nameInvalid';
  for (const key of ['agentCapacity', 'instanceCapacity', 'requestCpu', 'requestMemory', 'limitCpu', 'limitMemory'] as const) {
    if (input[key] && !quantity(input[key])) errors[key] = 'capacityInvalid';
  }
  if (input.existingClaim && !dnsSubdomain(input.existingClaim)) errors.existingClaim = 'nameInvalid';
  if (names(input.imagePullSecrets).some((name) => !dnsSubdomain(name))) errors.imagePullSecrets = 'nameInvalid';
  const selected = selectors(input.nodeSelector);
  if (!selected || selected['kubernetes.io/arch'] !== undefined && !architectures.includes(selected['kubernetes.io/arch'])
    || selected['kubernetes.io/os'] && selected['kubernetes.io/os'] !== 'linux') errors.nodeSelector = 'selectorInvalid';
  return errors;
}
/** JSON is a YAML 1.2 subset; serialization never interpolates shell/YAML syntax. */
export function nodeAgentHelmValues(release: NodeAgentKubernetesInstallation, settings: HelmInstallSettings) {
  if (Object.keys(helmInstallErrors(settings, release.architectures)).length) return "";
  // Keep generating a valid pin for the already published single-platform test Charts.
  const architectures = new Set(release.architectures);
  return JSON.stringify({ image: release.image, enabled: false,
    ...(architectures.size === 1 ? { architecture: release.architectures[0] } : {}),
    workloadNamespace: settings.workloadNamespace, storageClassName: settings.storageClassName,
    ...(settings.agentCapacity || settings.existingClaim ? { agentStorage: { capacity: settings.agentCapacity || undefined, existingClaim: settings.existingClaim || undefined } } : {}),
    ...(settings.instanceCapacity ? { instanceStorage: { capacity: settings.instanceCapacity } } : {}),
    ...(settings.imagePullSecrets ? { imagePullSecrets: names(settings.imagePullSecrets) } : {}),
    ...(settings.nodeSelector ? { nodeSelector: selectors(settings.nodeSelector) } : {}),
    ...(settings.requestCpu || settings.requestMemory || settings.limitCpu || settings.limitMemory ? {
      instanceResources: { requests: { cpu: settings.requestCpu || undefined, memory: settings.requestMemory || undefined },
        limits: { cpu: settings.limitCpu || undefined, memory: settings.limitMemory || undefined } },
    } : {}),
  }, null, 2) + "\n";
}
export function nodeAgentHelmCommand(release: NodeAgentKubernetesInstallation, settings: HelmInstallSettings) {
  const values = nodeAgentHelmValues(release, settings);
  if (!values) return "";
  const workloadNamespace = shellQuote(settings.workloadNamespace);
  const workloadManifest = JSON.stringify({ apiVersion: 'v1', kind: 'Namespace',
    metadata: { name: settings.workloadNamespace, labels: { 'pod-security.kubernetes.io/enforce': 'baseline' } } });
  return `(
th_kube_context=$(kubectl config current-context) || exit 1
th_workload_policy=$(kubectl --context "$th_kube_context" get namespace ${workloadNamespace} --ignore-not-found -o 'jsonpath={.metadata.name}{"/"}{.metadata.labels.pod-security\\.kubernetes\\.io/enforce}') || exit 1
case "$th_workload_policy" in
  '') printf '%s\\n' ${shellQuote(workloadManifest)} | kubectl --context "$th_kube_context" create -f - || exit 1 ;;
  */baseline) ;;
  *) printf 'Namespace %s must have pod-security.kubernetes.io/enforce=baseline.\\n' ${workloadNamespace} >&2; exit 1 ;;
esac
helm upgrade --install ${shellQuote(settings.release)} ${shellQuote(release.chart.reference)} --version ${shellQuote(release.chart.version)} --namespace ${shellQuote(settings.namespace)} --kube-context "$th_kube_context" --create-namespace --values - <<'TASKHANDOFF_HELM_VALUES'
${values}TASKHANDOFF_HELM_VALUES
)`;
}
export function nodeAgentKubernetesConnectCommand(settings: HelmInstallSettings, input: { controlPlaneUrl?: string; cloudOrigin?: string; cloud?: boolean }) {
  if (Object.keys(helmInstallErrors(settings)).length) return "";
  const args = input.cloud
    ? `cloud-bind --binding-token-stdin${input.cloudOrigin ? ` --cloud-origin ${shellQuote(input.cloudOrigin)}` : ""}`
    : `connect --join-token-stdin --control-plane ${shellQuote(input.controlPlaneUrl || "")}`;
  // Read from the terminal; the one-time credential is absent from history,
  // Kubernetes objects, Pod exec argv and Helm values.
  return `(\nprintf '%s' 'One-time code: ' >&2\nIFS= read -r -s TASK_HANDOFF_JOIN_CODE || exit 1\nprintf '\\n' >&2\nprintf '%s\\n' "$TASK_HANDOFF_JOIN_CODE" | kubectl --namespace ${shellQuote(settings.namespace)} exec -i deployment/${shellQuote(`${settings.release}-node-agent`.slice(0, 63).replace(/-+$/, ""))} -c node-agent -- task-handoff-node-agent ${args}\n)`;
}
