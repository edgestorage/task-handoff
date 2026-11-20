#!/usr/bin/env bash
set -euo pipefail
# Run in release CI or an authorized test host, never implicitly on the desktop.
TASK_IMAGE_ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$TASK_IMAGE_ROOT"
: "${TASK_HANDOFF_VERSION:?exact same-version runtime packages are required}"
: "${TASK_HANDOFF_NODE_BASE_IMAGE:?supply an immutable Node 24 Debian base image}"
: "${TASK_HANDOFF_NODE_AGENT_IMAGE:?supply the output image repository and exact version tag}"
case "$TASK_HANDOFF_NODE_BASE_IMAGE" in *@sha256:*) ;; *) echo 'Node base image must use a digest' >&2; exit 1 ;; esac
node -e 'const fs=require("node:fs"), p=JSON.parse(fs.readFileSync("release/npm/node-agent/package.json")); if(p.version!==process.env.TASK_HANDOFF_VERSION)process.exit(1)'
build_image() {
  docker buildx build --file docker/node-agent/Dockerfile \
    --build-arg "NODE_BASE_IMAGE=$TASK_HANDOFF_NODE_BASE_IMAGE" \
    --build-arg "TASK_HANDOFF_VERSION=$TASK_HANDOFF_VERSION" "$@" .
}
case "${1:---load}" in
  --push)
    image="$TASK_HANDOFF_NODE_AGENT_IMAGE"
    case "${image##*/}" in *:*) ;; *) echo 'Use an explicit version tag for the image index' >&2; exit 1 ;; esac
    image_repo="${image%:*}"
    image_stage=$(mktemp -d)
    trap 'rm -rf "$image_stage"' EXIT
    sources=()
    # Separate platform exports also work with Docker's classic image store.
    for arch in amd64 arm64; do
      build_image --platform "linux/$arch" --push --provenance=false --sbom=false \
        --metadata-file "$image_stage/$arch.json" --tag "$image-$arch"
      digest=$(node -e 'const d = JSON.parse(require("node:fs").readFileSync(process.argv[1]))["containerimage.digest"]; if (!/^sha256:[a-f0-9]{64}$/.test(d || "")) process.exit(1); console.log(d);' "$image_stage/$arch.json")
      sources+=("$image_repo@$digest")
    done
    docker buildx imagetools create --tag "$image" "${sources[@]}" ;;
  --load) image_output=(--load)
    if [[ -n "${TASK_HANDOFF_NODE_AGENT_PLATFORM:-}" ]]; then
      case "$TASK_HANDOFF_NODE_AGENT_PLATFORM" in linux/amd64|linux/arm64) ;; *) echo 'Unsupported test image platform' >&2; exit 1 ;; esac
      image_output+=(--platform "$TASK_HANDOFF_NODE_AGENT_PLATFORM")
    fi
    build_image "${image_output[@]}" --tag "$TASK_HANDOFF_NODE_AGENT_IMAGE" ;;
  *) echo 'Usage: build-node-agent-image.sh [--load|--push]' >&2; exit 1 ;;
esac
