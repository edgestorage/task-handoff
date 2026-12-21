import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from 'node:crypto';
import { buildInstanceClaim } from '../src/runtimes/kubernetes/builders.ts';
import { acceptedUntil, assertKubernetesProfileCompatible, kubernetesRuntimeEnabled, parseKubernetesProfile, resolveKubernetesDeploymentProfile } from "../src/runtimes/kubernetes/profile.ts";

function profile() {
  return {
    version: 1, namespace: "workloads", architecture: "arm64", serviceAccountName: "instances",
    storage: { storageClassName: "csi-rwop", capacity: "20Gi" },
    resources: { requests: { cpu: "100m", memory: "256Mi" }, limits: { cpu: "2", memory: "2Gi" } },
    security: { podSecurity: "baseline", uid: 1000, gid: 1000 },
  };
}

test('instance PVCs follow the initially bound Agent class across default changes and reject storage migration', () => {
  const input = { ...profile(), storage: { capacity: '20Gi' } };
  const resolve = (actual: string, saved?: unknown, config = input) => resolveKubernetesDeploymentProfile(config, 'system', saved, 'linux', 'arm64', actual);
  const first = resolve('csi-a');
  const restarted = resolve('csi-a', { ...first, future: true });
  const claim = buildInstanceClaim({ nodeId: 'node', runtimeId: 'runtime', instanceId: 'instance' }, restarted);
  assert.equal(claim.spec?.storageClassName, 'csi-a');
  assert.deepEqual(claim.spec?.accessModes, ['ReadWriteOncePod']);
  assert.throws(() => resolve('csi-b', first), { code: 'KUBERNETES_PROFILE_MIGRATION_REQUIRED' });
  assert.throws(() => resolve('csi-a', undefined, profile()), /original claim/);
  assert.throws(() => resolve(''));
});

test('only current administrator evidence for this cluster, identity and complete profile permits admission', () => {
  const deployment = { profile: parseKubernetesProfile(profile(), 'system'), pod: { namespace: 'system' } };
  const ca = Buffer.from('cluster');
  const report = { version: 1, reportId: 'acceptance-1', systemNamespace: 'system', agentClaim: 'agent', profile: profile(),
    caSha256: createHash('sha256').update(ca).digest('hex'), verifiedAt: new Date(1000).toISOString(), expiresAt: new Date(3000).toISOString(),
    checks: { rwop: true, sqliteLocking: true, fsync: true, networkPolicy: true, metadataIsolation: true, secretEncryption: true, baseline: true, rbac: true, fencing: true } };
  const check = (input: unknown, now = 2000) => acceptedUntil(input, deployment, 'agent', ca, now);
  assert.equal(check(report), 3000);
  for (const key of Object.keys(report.checks)) assert.equal(check({ ...report, checks: { ...report.checks, [key]: false } }), 0);
  for (const invalid of [null, {}, { ...report, systemNamespace: 'other' }, { ...report, agentClaim: 'other' },
    { ...report, caSha256: '0'.repeat(64) }, { ...report, profile: { ...profile(), architecture: 'amd64' } }]) assert.equal(check(invalid), 0);
  assert.equal(check(report, 999), 0);
  assert.equal(check(report, 3000), 0);
});

test("Kubernetes runtime enable requires the exact literal 1", () => {
  for (const value of [undefined, "", "0", "true", "yes", "on", " 1", "1 ", "01"]) {
    assert.equal(kubernetesRuntimeEnabled({ TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED: value }), false);
  }
  assert.equal(kubernetesRuntimeEnabled({ TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED: "1" }), true);
  for (const mode of ['standard', 'signed', '', 'unknown']) {
    assert.equal(kubernetesRuntimeEnabled({ TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED: '1', TASK_HANDOFF_KUBERNETES_ADMISSION_MODE: mode }),
      mode === 'standard' || mode === 'signed');
  }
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
    const initial = resolveKubernetesDeploymentProfile(config, "system", undefined, "linux", agent, 'csi-rwop');
    assert.equal(initial.architecture, workload);
    const restarted = resolveKubernetesDeploymentProfile(config, "system", initial, "linux", other, 'csi-rwop');
    assert.deepEqual(restarted, initial);
    assert.doesNotThrow(() => assertKubernetesProfileCompatible(initial, restarted));
  }
  assert.throws(() => resolveKubernetesDeploymentProfile(profile(), "system", undefined, "linux", "x64", 'csi-rwop'), /does not match/);
  assert.throws(() => resolveKubernetesDeploymentProfile(config, "system", undefined, "linux", "s390x", 'csi-rwop'), /does not match/);
});
