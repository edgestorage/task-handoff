import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { acceptedUntil, dnsSubdomain, KubernetesProfileSchema, type KubernetesProfile } from './profile.ts';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const authoritySchema = z.object({ version: z.literal(1), publicKeyPem: z.string().min(1), activeSha256: digest.nullable() });
const isolation = z.object({ control: z.literal('reachable'), workload: z.literal('blocked') });
const evidenceSchema = z.object({
  purpose: z.literal('taskhandoff.kubernetes.admission'), version: z.literal(1),
  verifiedAt: z.string().datetime(), expiresAt: z.string().datetime(),
  caSha256: digest, policySha256: digest, systemNamespace: z.string().min(1),
  agentClaim: z.string().min(1), agentClaimUid: z.string().min(1), profile: KubernetesProfileSchema,
  probes: z.object({
    transcriptSha256: digest, storageClassName: z.string().min(1),
    initialWorker: dnsSubdomain, recoveryWorker: dnsSubdomain,
    concurrentMount: z.literal('rejected'), recovery: z.literal('data-verified'),
    peer: isolation, api: isolation, metadata: isolation,
    callback: z.literal('reachable'), proxy: z.literal('reachable'), dns: z.literal('resolved'),
  }),
  management: z.object({ baselineSha256: digest, encryptionAtRestSha256: digest, fencingSha256: digest }),
});

type Scope = { profile: KubernetesProfile; pod: { namespace: string }; agentClaim: string; agentClaimUid: string; policySha256: string };
type Projection = { authority: unknown; evidence: Buffer; signature: Buffer; legacy: unknown; ca: Buffer };
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function verifiedAdmission(scope: Scope, projection: Projection, now = Date.now()) {
  try {
    const { authority, evidence, signature, legacy, ca } = projection;
    const trust = authoritySchema.parse(authority);
    if (!ca.length || trust.activeSha256 !== sha256(evidence) || signature.length !== 64) return;
    const key = createPublicKey(trust.publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, evidence, key, signature)) return;
    const report = evidenceSchema.parse(JSON.parse(evidence.toString('utf8')));
    if (report.caSha256 !== sha256(ca) || report.systemNamespace !== scope.pod.namespace
      || report.agentClaim !== scope.agentClaim || report.agentClaimUid !== scope.agentClaimUid
      || report.policySha256 !== scope.policySha256 || !isDeepStrictEqual(report.profile, scope.profile)
      || report.probes.storageClassName !== scope.profile.storage.storageClassName
      || report.probes.initialWorker === report.probes.recoveryWorker || Date.parse(report.verifiedAt) > now) return;
    const expires = Math.min(Date.parse(report.expiresAt), acceptedUntil(legacy, scope, scope.agentClaim, ca, now));
    if (expires > now) return { report, expires };
  } catch { return; }
}

export function admissionExpiry(scope: Scope, projection: Projection, now = Date.now()) {
  return verifiedAdmission(scope, projection, now)?.expires ?? 0;
}

const defaultDirectories = {
  admission: '/etc/task-handoff-admission', acceptance: '/etc/task-handoff-acceptance',
  serviceAccount: '/var/run/secrets/kubernetes.io/serviceaccount',
};

export class KubernetesAdmission {
  private readonly scope: Scope;
  private readonly directories: typeof defaultDirectories;
  private readonly watchers: fs.FSWatcher[] = [];
  private startupCheck?: NodeJS.Immediate;
  private reconnect?: NodeJS.Timeout;
  private failures = 0;
  private timer?: NodeJS.Timeout;
  private expiry = 0;
  private reportIdentity?: string;
  private changed?: (valid: boolean) => void;

  constructor(scope: Scope, directories = defaultDirectories) {
    this.scope = scope;
    this.directories = directories;
  }

  valid() { return this.expiry > Date.now(); }

  start(changed: (valid: boolean) => void) {
    this.stop();
    this.changed = changed;
    this.watch();
  }

  private watch() {
    if (!this.changed) return;
    try {
      for (const directory of Object.values(this.directories)) {
        const watcher = fs.watch(directory, { persistent: false }, () => {
          if (this.watchers.includes(watcher)) this.refresh();
        });
        this.watchers.push(watcher);
        const lost = () => { if (this.watchers.includes(watcher)) this.failClosed(); };
        watcher.on('error', lost);
        watcher.on('close', lost);
      }
    } catch { this.failClosed(); return; }
    this.failures = 0;
    this.startupCheck = setImmediate(() => this.refresh());
    this.refresh(true);
  }

  private failClosed() {
    this.disconnect();
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.failures++, 5));
    this.reconnect = setTimeout(() => this.watch(), delay).unref();
    if (this.failures === 1) this.changed?.(false);
  }

  private refresh(initial = false) {
    if (!this.changed) return;
    const { admission, acceptance, serviceAccount } = this.directories;
    const previous = this.reportIdentity;
    const lapsed = previous !== undefined && !this.valid();
    this.reportIdentity = undefined;
    this.expiry = 0;
    clearTimeout(this.timer);
    try {
      const generation = fs.realpathSync(path.join(admission, '..data'));
      const evidence = fs.readFileSync(path.join(generation, 'evidence.json'));
      const legacy = fs.readFileSync(path.join(acceptance, 'report.json'));
      const expires = admissionExpiry(this.scope, {
        authority: JSON.parse(fs.readFileSync(path.join(generation, 'authority.json'), 'utf8')),
        evidence,
        signature: fs.readFileSync(path.join(generation, 'evidence.sig')),
        legacy: JSON.parse(legacy.toString('utf8')),
        ca: fs.readFileSync(path.join(serviceAccount, 'ca.crt')),
      });
      if (expires > Date.now() && generation === fs.realpathSync(path.join(admission, '..data'))) {
        this.reportIdentity = `${sha256(evidence)}:${sha256(legacy)}`;
        this.expiry = expires;
      }
    } catch { this.expiry = 0; }
    if (this.expiry) {
      this.timer = setTimeout(() => this.refresh(), Math.min(2_147_483_647, Math.max(1, this.expiry - Date.now()))).unref();
    }
    if (initial || lapsed || previous !== this.reportIdentity) this.changed(this.valid());
  }

  private disconnect() {
    clearImmediate(this.startupCheck);
    clearTimeout(this.reconnect);
    this.expiry = 0;
    this.reportIdentity = undefined;
    clearTimeout(this.timer);
    for (const watcher of this.watchers.splice(0)) watcher.close();
  }

  stop() {
    this.changed = undefined;
    this.failures = 0;
    this.disconnect();
  }
}
