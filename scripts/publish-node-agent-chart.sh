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
if [[ $# -gt 1 || ($# -eq 1 && "$1" != --push) ]]; then
  echo 'Usage: publish-node-agent-chart.sh [--push]' >&2
  exit 1
fi
node scripts/validate-kubernetes-release.mjs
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
const image = { repository: env.TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY, digest: env.TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST };
let values = fs.readFileSync(`${chart}/values.yaml`, 'utf8');
for (const [key, value] of [['image', image], ['imageArchitectures', architectures]]) {
  const field = new RegExp(`^${key}:.*(?:\\n  .*)*`, 'gm');
  if (values.match(field)?.length !== 1) throw new Error(`Expected one top-level ${key} in Chart defaults.`);
  values = values.replace(field, () => `${key}: ${JSON.stringify(value)}`);
}
fs.writeFileSync(`${chart}/values.yaml`, values);
fs.writeFileSync(`${env.TASK_CHART_STAGE}/installation.json`, JSON.stringify({
  chart: { reference: `${env.TASK_HANDOFF_CHART_OCI_REPOSITORY}/taskhandoff-node-agent`, version: env.TASK_HANDOFF_CHART_VERSION, imagePinned: true, managedDeployment: true,
    ...(env.TASK_HANDOFF_VERIFIED_DIRECT_INSTALL_DIGEST === image.digest ? { directInstallClaim: true } : {}),
    ...(env.TASK_HANDOFF_VERIFIED_CLOUD_INSTALL_DIGEST === image.digest ? { cloudInstallClaim: true } : {}) },
  image,
  architectures,
}, null, 2) + '\n');
JS
helm lint "$TASK_CHART_STAGE/taskhandoff-node-agent" --set-string "storageClassName=$TASK_HANDOFF_KUBERNETES_STORAGE_CLASS"
archive="taskhandoff-node-agent-$TASK_HANDOFF_CHART_VERSION.tgz"
helm package "$TASK_CHART_STAGE/taskhandoff-node-agent" --destination "$TASK_CHART_STAGE"
if [[ "${1:-}" == --push ]]; then
  helm push "$TASK_CHART_STAGE/$archive" "$TASK_HANDOFF_CHART_OCI_REPOSITORY"
  mkdir "$TASK_CHART_STAGE/received"
  helm pull "$TASK_HANDOFF_CHART_OCI_REPOSITORY/taskhandoff-node-agent" --version "$TASK_HANDOFF_CHART_VERSION" --destination "$TASK_CHART_STAGE/received"
  cmp "$TASK_CHART_STAGE/$archive" "$TASK_CHART_STAGE/received/$archive"
fi
mkdir -p release/kubernetes
cp "$TASK_CHART_STAGE/$archive" "release/kubernetes/$archive"
cp "$TASK_CHART_STAGE/installation.json" release/kubernetes/installation.json
