import assert from "node:assert/strict";
import test from "node:test";
import { assertKubernetesProfileCompatible, kubernetesRuntimeEnabled, parseKubernetesProfile, resolveKubernetesDeploymentProfile } from "../src/runtimes/kubernetes/profile.ts";

function profile() {
  return {
    version: 1, namespace: "workloads", architecture: "arm64", serviceAccountName: "instances",
    storage: { storageClassName: "csi-rwop", capacity: "20Gi" },
    resources: { requests: { cpu: "100m", memory: "256Mi" }, limits: { cpu: "2", memory: "2Gi" } },
    security: { podSecurity: "baseline", uid: 1000, gid: 1000 },
  };
}

test("Kubernetes runtime enable requires the exact literal 1", () => {
  for (const value of [undefined, "", "0", "true", "yes", "on", " 1", "1 ", "01"]) {
    assert.equal(kubernetesRuntimeEnabled({ TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED: value }), false);
  }
  assert.equal(kubernetesRuntimeEnabled({ TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED: "1" }), true);
});

test("private profile sanitizes future fields without exposing or accepting cluster credentials", () => {
  const parsed = parseKubernetesProfile({
    ...profile(), future: "ignored", kubeconfig: "not-a-supported-input", profiles: undefined,
    storage: { ...profile().storage, future: "ignored" },
  }, "system");
  assert.deepEqual(parsed, { ...profile(), nodeSelector: {}, imagePullSecrets: [] });
  assert.throws(() => parseKubernetesProfile([profile(), profile()], "system"));
});

test("namespace, architecture, required storage and security errors fail before resource creation", () => {
  assert.throws(() => parseKubernetesProfile(profile(), "workloads"), { code: "KUBERNETES_PROFILE_INVALID" });
  for (const input of [
    { ...profile(), namespace: "../system" }, { ...profile(), namespace: "invalid.UPPER" },
    { ...profile(), architecture: "universal" },
    { ...profile(), nodeSelector: { "kubernetes.io/arch": "amd64" } },
    { ...profile(), storage: { storageClassName: "csi", capacity: "0Gi" } },
    { ...profile(), storage: { storageClassName: "csi", capacity: "-1Gi" } },
    { ...profile(), security: { ...profile().security, podSecurity: "privileged" } },
  ]) assert.throws(() => parseKubernetesProfile(input, "system"));
});

test("existing workload storage and identity cannot silently move to a new profile", () => {
  const previous = parseKubernetesProfile(profile(), "system");
  for (const input of [
    { ...profile(), namespace: "new-workloads" }, { ...profile(), architecture: "amd64" },
    { ...profile(), serviceAccountName: "other-identity" },
    { ...profile(), storage: { ...profile().storage, capacity: "40Gi" } },
    { ...profile(), storage: { ...profile().storage, storageClassName: "other-csi" } },
    { ...profile(), security: { ...profile().security, uid: 2000 } },
  ]) {
    assert.throws(() => assertKubernetesProfileCompatible(previous, parseKubernetesProfile(input, "system")), {
      code: "KUBERNETES_PROFILE_MIGRATION_REQUIRED",
    });
  }
  assert.doesNotThrow(() => assertKubernetesProfileCompatible(previous, parseKubernetesProfile({
    ...profile(), resources: { requests: { cpu: "200m" }, limits: {} }, imagePullSecrets: ["registry-key"],
  }, "system")));
});

test("automatic architecture follows the first Agent placement and preserves the stored workload architecture on reschedule", () => {
  const { architecture: _pin, ...config } = profile();
  for (const [agent, workload, other] of [["x64", "amd64", "arm64"], ["arm64", "arm64", "x64"]]) {
    const initial = resolveKubernetesDeploymentProfile(config, "system", undefined, "linux", agent);
    assert.equal(initial.architecture, workload);
    const restarted = resolveKubernetesDeploymentProfile(config, "system", initial, "linux", other);
    assert.deepEqual(restarted, initial);
    assert.doesNotThrow(() => assertKubernetesProfileCompatible(initial, restarted));
  }
  assert.throws(() => resolveKubernetesDeploymentProfile(profile(), "system", undefined, "linux", "x64"), /does not match/);
  assert.throws(() => resolveKubernetesDeploymentProfile(config, "system", undefined, "linux", "s390x"), /does not match/);
});
