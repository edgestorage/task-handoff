import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { verifiedAdmission } from '../packages/node-agent/src/runtimes/kubernetes/admission.ts';
import { parseKubernetesProfile } from '../packages/node-agent/src/runtimes/kubernetes/profile.ts';

function read(directory, name) {
  const file = path.join(directory, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) throw new Error(`Missing or empty regular file: ${name}`);
  return fs.readFileSync(file);
}

function json(bytes, name) {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error(`Invalid JSON: ${name}`); }
}

function attachment(directory, name, expected) {
  const bytes = read(directory, name);
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error(`Digest mismatch: ${name}`);
  return bytes;
}

function validEndpoint(value) {
  if (typeof value !== 'string') return false;
  const match = /^(?:\[([a-fA-F0-9:.]+)\]|([\d.]+)):([1-9]\d{0,4})$/.exec(value);
  return match && Number(match[3]) <= 65535 && (match[1] ? isIP(match[1]) === 6 : isIP(match[2]) === 4);
}

function verifyTranscript(transcript, report, endpoints) {
  const { probes } = report;
  if (transcript?.version !== 1 || transcript.systemNamespace !== report.systemNamespace
    || transcript.workloadNamespace !== report.profile.namespace || transcript.caSha256 !== report.caSha256
    || transcript.policySha256 !== report.policySha256 || transcript.agentClaimUid !== report.agentClaimUid) {
    throw new Error('Probe transcript does not match the authorized deployment');
  }
  const volume = transcript.volume;
  if (volume?.storageClassName !== probes.storageClassName || volume.initialWorker !== probes.initialWorker
    || volume.recoveryWorker !== probes.recoveryWorker || volume.accessMode !== 'ReadWriteOncePod'
    || volume.concurrentMount !== probes.concurrentMount || volume.recovery !== probes.recovery
    || typeof volume.claimUid !== 'string' || !volume.claimUid.trim() || volume.claimUid === report.agentClaimUid
    || volume.recoveredClaimUid !== volume.claimUid) throw new Error('Invalid disposable volume recovery evidence');
  for (const target of ['peer', 'api', 'metadata']) {
    const checks = transcript.network?.[target];
    const expected = endpoints?.[target];
    if (!Array.isArray(expected) || !expected.length || !expected.every(validEndpoint)
      || new Set(expected).size !== expected.length) throw new Error(`Invalid authorized endpoints: ${target}`);
    const missing = new Set(expected);
    if (!Array.isArray(checks) || !checks.every(check => missing.delete(check?.endpoint)
      && check.before === 'connected' && check.after === 'connected'
      && ['timeout', 'ECONNREFUSED', 'EHOSTUNREACH', 'EACCES'].includes(check.workload)) || missing.size) {
      throw new Error(`Missing or inconclusive isolation control: ${target}`);
    }
  }
  for (const required of ['callback', 'proxy', 'dns']) {
    if (transcript.network[required] !== probes[required]) throw new Error(`Missing positive check: ${required}`);
  }
}

export function verifyBundle(trusted, bundle) {
  if (fs.realpathSync(trusted) === fs.realpathSync(bundle)) throw new Error('Separate trusted inputs from verifier output');
  const expected = json(read(trusted, 'scope.json'), 'scope.json');
  const scope = { ...expected, pod: { namespace: expected.systemNamespace },
    profile: parseKubernetesProfile(expected.profile, expected.systemNamespace) };
  const verified = verifiedAdmission(scope, {
    ca: read(trusted, 'ca.crt'), authority: json(read(trusted, 'authority.json'), 'authority.json'),
    legacy: json(read(trusted, 'report.json'), 'report.json'),
    evidence: read(bundle, 'evidence.json'), signature: read(bundle, 'evidence.sig'),
  });
  if (!verified) throw new Error('Admission rejected: check authorization, signature, scope, expiry and legacy acceptance');
  const { report, expires } = verified;
  const transcript = attachment(bundle, 'transcript.json', report.probes.transcriptSha256);
  verifyTranscript(json(transcript, 'transcript.json'), report, expected.endpoints);
  attachment(trusted, 'baseline.evidence', report.management.baselineSha256);
  attachment(trusted, 'encryptionAtRest.evidence', report.management.encryptionAtRestSha256);
  attachment(trusted, 'fencing.evidence', report.management.fencingSha256);
  if (expires <= Date.now()) throw new Error('Admission expired during verification');
  return { result: 'bundle-consistent', expiresAt: new Date(expires).toISOString() };
}

if (import.meta.main) {
  if (process.argv.length !== 4) {
    console.error('Usage: node scripts/verify-kubernetes-admission.mjs <trusted-directory> <verifier-directory>');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(verifyBundle(process.argv[2], process.argv[3]))); }
    catch (error) {
      console.error(error.constructor === Error ? error.message : 'Invalid admission bundle or deployment profile');
      process.exitCode = 1;
    }
  }
}
