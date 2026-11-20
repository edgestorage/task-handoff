# TaskHandoff Node Agent

Install one Agent per release and one workload profile. Kubernetes >=1.29, enforcing NetworkPolicy, encrypted Secrets at rest and a CSI StorageClass supporting ReadWriteOncePod are prerequisites. Verify SQLite WAL, fsync and lock semantics on the actual filesystem. NFS-like shared storage and RWO/RWX fallback are unsupported.

Pre-create separate system/workload namespaces; this Chart never owns Namespace objects. Set the workload namespace Pod Security enforce level to `baseline` (the public agent user intentionally retains passwordless sudo). Use a dedicated workload namespace: its isolation policy selects all Pods.

```sh
kubectl create namespace taskhandoff-system
kubectl create namespace taskhandoff-workloads
kubectl label namespace taskhandoff-workloads pod-security.kubernetes.io/enforce=baseline
# Fill image.repository, immutable image.digest and verified storageClassName first.
helm lint ./charts/taskhandoff-node-agent --values taskhandoff-values.json
helm upgrade --install taskhandoff ./charts/taskhandoff-node-agent \
  --namespace taskhandoff-system --values taskhandoff-values.json
kubectl --namespace taskhandoff-system rollout status deployment/taskhandoff-node-agent
```

The Control Plane installation guide uses a verified release descriptor and pins the OCI Chart version. The source Chart intentionally has no invented/default image digest. Keep `enabled: false` until your cluster/storage/network acceptance passes. In-cluster SDK authentication uses the Agent ServiceAccount only; the UI never collects kubeconfig.

Published Charts use a single immutable image index for Linux `amd64` and `arm64`. Kubernetes schedules the Agent on either supported architecture, and the container runtime pulls the matching image. A new Agent records its first architecture for workloads; restarts and upgrades retain that workload architecture even if the Agent moves to a different worker. The optional Helm `architecture` value constrains both Agent and workload placement when the operator needs a specific architecture. For a development image, set `imageArchitectures` to the platforms actually present in the supplied digest.

This candidate remains under development. Its runtime readiness checks currently cover the bundled artifact/bootstrap and resource watches; they do not automatically validate CSI/SQLite semantics, NetworkPolicy enforcement or cluster Secret encryption evidence. Setting `enabled: true` does not certify these prerequisites. No production installation descriptor or production support matrix has been released for this candidate.

Once installed, generate a fresh enrollment code in the Control Plane. Run `kubectl exec -i ... -- task-handoff-node-agent connect --join-token-stdin --control-plane ...` (or `cloud-bind --binding-token-stdin`) and send one line through standard input. Never put codes in values, Secrets, environment variables or exec argv. The Agent stores its durable identity in SQLite, exposes a stable ClusterIP Service for instance registration and proxies instance APIs through per-instance Services. Direct management from outside the cluster requires your own authenticated network exposure; the default policy allows instance callbacks and the outgoing reverse connection.

Workloads run one replica in a Recreate Deployment and use one RWOP PVC for data, home, workspace and runtime. Stop scales to zero and waits for every old Pod to terminate. Persistent directories survive; the container writable layer and system package installations do not. Bake system dependencies into the environment image. Only verified images with Node >=24.15, bash, sudo and agent uid/gid 1000 are supported initially. Environment images must be tested on the selected architecture; image tags alone do not prove compatibility.

Agent shutdown does not stop workloads. Helm uninstall keeps the Agent PVC/profile ConfigMap and workload ServiceAccount/NetworkPolicy; it does not delete any business objects. Back up the SQLite database with SQLite's backup API and snapshot the associated private config directory consistently before upgrades. Reinstall with the same release name, namespaces, profile and original claim (or `agentStorage.existingClaim`). Kept objects retain Helm ownership metadata for this same release. Do not reuse the identity in another live Agent. RWOP is required for the identity PVC too.

Upgrade the image digest and Chart version explicitly. The Agent continuously converges running instances to its bundled desired release; stopped instances update only on their next explicit start. Disable new create/start/restart/upgrade with `enabled: false`; observe, proxy, stop and delete remain available. Do not use `--atomic` or automatic rollback until the exact database/image pair has passed rollback acceptance. Additive SQLite tables are readable by the N-1 baseline, but schema readability alone does not prove old-program behavior safety. Keep a verified supporting version for rescue.

Changing namespace, architecture, storage class/capacity or uid/gid is an explicit migration: stop all instances, confirm all Pods are gone, fence any unreachable worker, back up Agent identity and all claims, migrate offline, then reinstall with the same identity and validated profile. No force-delete, forced volume detach or unfenced takeover is supported. RWOP does not fence a partitioned worker.

NetworkPolicy isolates by Pod/namespace and port; it cannot authorize individual HTTP routes. Application authentication still protects management and cross-instance requests. Default workload egress allows DNS and public HTTP(S)/SSH while excluding private, loopback and metadata IPv4 ranges. Configure/verify IPv6 isolation at the CNI boundary before enabling dual-stack; the default policy does not grant IPv6 egress. Private Git, proxies and internal model endpoints need an administrator-reviewed policy addition with the exact destination. Do not widen it to the Kubernetes API or metadata services.

Build and push the Agent index with `scripts/build-node-agent-image.sh --push` using the same-version packaged Agent and an immutable multi-platform Node base image. Each platform build runs the packaged-runtime checks before pushing. Use `--load` to build a single platform for local testing. Then run `scripts/publish-node-agent-chart.sh` with the verified index digest, exact Chart version and OCI registry. It refuses to package an index without distinct Linux `amd64` and `arm64` images. Pass `--push` to publish the resulting Chart. The emitted installation descriptor is consumed by Control Plane.
