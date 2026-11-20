import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
const root = '/opt/task-handoff/node-agent';
const version = process.argv[2];
const targetArchitecture = { amd64: 'x64', arm64: 'arm64' }[process.argv[3]];
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (!version || manifest.version !== version || manifest.name !== '@task-handoff/node-agent'
  || process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)
  || (process.argv[3] && targetArchitecture !== process.arch)) throw new Error('Node Agent image identity or architecture mismatch.');
for (const file of ['dist/cli.js', 'dist/kubernetes-init.js', 'docker/git-provisioning-helper', 'docker/entrypoint.sh', 'docker/instance-launcher.sh', 'docker/instance-launcher.mjs', 'docker/private-config.mjs', 'docker/runtime-installer.mjs', 'docker/git-provision.sh', 'docker/js-runtime.sh']) {
  if (!fs.statSync(path.join(root, file)).isFile()) throw new Error(`Node Agent image is missing ${file}.`);
}
const stem = path.join(root, 'runtime-artifacts', `controlled-instance-runtime-${version}-linux-universal`);
const expected = JSON.parse(fs.readFileSync(`${stem}.manifest.json`, 'utf8'));
const checksum = fs.readFileSync(`${stem}.tar.gz.sha256`, 'utf8').trim().split(/\s+/)[0];
const hash = crypto.createHash('sha256');
for await (const chunk of fs.createReadStream(`${stem}.tar.gz`)) hash.update(chunk);
if (!/^[a-f0-9]{64}$/.test(checksum) || hash.digest('hex') !== checksum || expected.version !== version
  || expected.packageName !== '@task-handoff/controlled-instance' || expected.platform !== 'linux' || expected.arch !== 'universal'
  || expected.launcherAbi !== 1 || expected.formatVersion !== 1) throw new Error('Bundled artifact manifest or checksum is invalid.');
const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'th-image-gate-'));
try {
  const env = { ...process.env, TASK_HANDOFF_INSTANCE_RUNTIME_ROOT: runtime };
  const installer = path.join(root, 'docker/runtime-installer.mjs');
  const installed = spawnSync('node', [installer, 'install', '--artifact', `${stem}.tar.gz`, '--version', version,
    '--sha256', expected.sha256, '--platform', 'linux', '--arch', 'universal', '--launcher-abi', '1'], { env, encoding: 'utf8' });
  if (installed.status !== 0) throw new Error('Bundled artifact payload/ABI verification failed.');
  const verified = spawnSync('node', [installer, 'verify-active'], { env, encoding: 'utf8' });
  if (verified.status !== 0 || JSON.stringify(JSON.parse(verified.stdout)) !== JSON.stringify(expected)) throw new Error('Installed artifact identity mismatch.');
  const active = fs.realpathSync(path.join(runtime, 'current'));
  const runtimePackage = JSON.parse(fs.readFileSync(path.join(active, 'package.json'), 'utf8'));
  const implementation = runtimePackage.taskHandoffRuntime?.implementation ?? 'node';
  if (implementation === 'node') {
    const require = createRequire(path.join(active, 'package.json'));
    require(path.join(active, 'node_modules/node-pty'));
  } else if (implementation === 'rust') {
    // Follow the packaged launcher so its architecture/binary/dependency checks
    // remain authoritative; Rust artifacts intentionally do not bundle node-pty.
    const launched = spawnSync('node', [path.join(active, expected.entrypoint), '--version'], { env, encoding: 'utf8', timeout: 30_000 });
    if (launched.status !== 0 || !launched.stdout.includes(version)) throw new Error('Bundled Rust runtime could not execute on this architecture.');
  } else throw new Error('Unsupported bundled runtime implementation.');
  const sudo = spawnSync('sudo', ['-n', '-u', 'agent', 'sudo', '-n', 'true']);
  if (sudo.status !== 0) throw new Error('Supported agent user must retain passwordless sudo.');
} finally { fs.rmSync(runtime, { recursive: true, force: true }); }
console.log(`Verified Node Agent ${version} linux/${process.arch}, bundled artifact SHA and launcher ABI`);
