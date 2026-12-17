#!/usr/bin/env bash
set -euo pipefail
# Explicit release entrypoint; packaging is local unless --push is supplied.
TASK_CHART_ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$TASK_CHART_ROOT"
: "${TASK_HANDOFF_CHART_VERSION:?exact chart version required}"
: "${TASK_HANDOFF_VERSION:?exact application version required}"
: "${TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY:?image repository required}"
: "${TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST:?verified image digest required}"
: "${TASK_HANDOFF_CHART_OCI_REPOSITORY:?OCI repository without chart name required}"
: "${TASK_HANDOFF_KUBERNETES_STORAGE_CLASS:?verified RWOP CSI class required for lint}"
case "$TASK_HANDOFF_CHART_OCI_REPOSITORY" in
  oci://*) ;;
  *) echo 'Chart OCI repository must start with oci://.' >&2; exit 1 ;;
esac
if [[ "$TASK_HANDOFF_CHART_OCI_REPOSITORY" == */ ]]; then
  echo 'Chart OCI repository must not end with a slash.' >&2
  exit 1
fi
if [[ ! "$TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  echo 'An immutable image index digest is required.' >&2
  exit 1
fi
TASK_CHART_STAGE=$(mktemp -d)
trap 'rm -rf "$TASK_CHART_STAGE"' EXIT
cp -R charts/taskhandoff-node-agent "$TASK_CHART_STAGE/"
export TASK_CHART_STAGE
docker buildx imagetools inspect --raw "$TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY@$TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST" > "$TASK_CHART_STAGE/image-index.json"
node --input-type=module <<'JS'
import fs from 'node:fs';
const env = process.env;
for (const value of [env.TASK_HANDOFF_CHART_VERSION, env.TASK_HANDOFF_VERSION]) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value || '')) throw new Error('Invalid release version.');
}
const index = JSON.parse(fs.readFileSync(`${env.TASK_CHART_STAGE}/image-index.json`, 'utf8'));
const architectures = ['amd64', 'arm64'];
const manifests = index.manifests ?? [];
const digests = architectures.map((architecture) => {
  const matches = manifests.filter((manifest) => manifest.platform?.os === 'linux' && manifest.platform.architecture === architecture);
  if (matches.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(matches[0].digest)) throw new Error(`Expected exactly one Linux ${architecture} image in the verified index.`);
  return matches[0].digest;
});
if (digests[0] === digests[1]) throw new Error('The image index must reference a distinct image for each architecture.');
const chart = `${env.TASK_CHART_STAGE}/taskhandoff-node-agent`;
let yaml = fs.readFileSync(`${chart}/Chart.yaml`, 'utf8').replace(/^version:.*$/m, `version: ${env.TASK_HANDOFF_CHART_VERSION}`).replace(/^appVersion:.*$/m, `appVersion: "${env.TASK_HANDOFF_VERSION}"`);
fs.writeFileSync(`${chart}/Chart.yaml`, yaml);
let values = fs.readFileSync(`${chart}/values.yaml`, 'utf8').replace(/^  repository:.*$/m, `  repository: ${JSON.stringify(env.TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY)}`).replace(/^  digest:.*$/m, `  digest: ${JSON.stringify(env.TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST)}`).replace(/^imageArchitectures:.*$/m, `imageArchitectures: ${JSON.stringify(architectures)}`);
fs.writeFileSync(`${chart}/values.yaml`, values);
fs.writeFileSync(`${env.TASK_CHART_STAGE}/installation.json`, JSON.stringify({ chart: { reference: `${env.TASK_HANDOFF_CHART_OCI_REPOSITORY}/taskhandoff-node-agent`, version: env.TASK_HANDOFF_CHART_VERSION }, image: { repository: env.TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY, digest: env.TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST }, architectures }, null, 2) + '\n');
JS
helm lint "$TASK_CHART_STAGE/taskhandoff-node-agent" --set-string "storageClassName=$TASK_HANDOFF_KUBERNETES_STORAGE_CLASS"
mkdir -p release/kubernetes
helm package "$TASK_CHART_STAGE/taskhandoff-node-agent" --destination release/kubernetes
if [[ "${1:-}" == --push ]]; then
  helm push "release/kubernetes/taskhandoff-node-agent-$TASK_HANDOFF_CHART_VERSION.tgz" "$TASK_HANDOFF_CHART_OCI_REPOSITORY"
fi
cp "$TASK_CHART_STAGE/installation.json" release/kubernetes/installation.json
