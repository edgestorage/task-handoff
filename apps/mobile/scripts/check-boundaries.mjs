import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const expoConfig = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).expo;
const failures = [];

const forbiddenDependencies = [
  /^@task-handoff\/(?!protocol$|control-plane-client$|assistant-portrait$|cloud-contracts(?:\/mobile)?$)/,
  /^@auth0\//,
  /^@clerk\//,
  /^@supabase\//,
  /^firebase(?:\/|$)/,
];
for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
  if (forbiddenDependencies.some((pattern) => pattern.test(name))) {
    failures.push(`forbidden dependency: ${name}`);
  }
}

const imagePickerPlugin = expoConfig.plugins?.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-image-picker');
const cameraPermission = imagePickerPlugin?.[1]?.cameraPermission;
const microphonePermission = imagePickerPlugin?.[1]?.microphonePermission;
if (
  typeof cameraPermission !== 'string'
  || !/take photos for AI session attachments/i.test(cameraPermission)
  || !/remote desktop.*camera/i.test(cameraPermission)
  || typeof microphonePermission !== 'string'
  || !/remote desktop.*microphone/i.test(microphonePermission)
) {
  failures.push('expo-image-picker must declare the App Store purpose strings for camera attachments and the bundled WebRTC camera and microphone APIs');
}

const productionFiles = sourceFiles(path.join(root, 'app')).concat(sourceFiles(path.join(root, 'src')));
const networkOwners = new Set([
  // Cloud endpoint discovery owns its DoH and cloud HTTP transport, while all
  // account/Relay traffic still goes through the cloud contract clients.
  path.join(root, 'src', 'control-plane', 'browser-context.ts'),
  path.join(root, 'src', 'control-plane', 'direct-enrollment.ts'),
  path.join(root, 'src', 'control-plane', 'direct-transport.ts'),
  path.join(root, 'src', 'control-plane', 'relay-channel.ts'),
  path.join(root, 'src', 'cloud-discovery', 'transport.ts'),
]);
const forbiddenSourcePatterns = [
  [/\bNodeAgentTransport\b/, 'NodeAgentTransport'],
  [/\bnodeCredential\b/, 'Node credential'],
  [/\brelayEndpoint\b/, 'relay endpoint'],
  [/\baccessTicket\b/, 'access ticket'],
];
// `@task-handoff/protocol/node-agent-capabilities` is the shared protocol helper for the public
// node capability document, not the node-agent runtime; only the runtime/transport itself is forbidden.
const allowedNodeAgentModules = new Set(['@task-handoff/protocol/node-agent-capabilities']);
for (const file of productionFiles) {
  const source = fs.readFileSync(file, 'utf8');
  for (const [pattern, label] of forbiddenSourcePatterns) {
    if (pattern.test(source)) failures.push(`${relative(file)} contains ${label}`);
  }
  for (const [, modulePath] of source.matchAll(/from\s+['"]([^'"]*node-agent[^'"]*)['"]/gu)) {
    if (!allowedNodeAgentModules.has(modulePath)) failures.push(`${relative(file)} imports forbidden node-agent transport ${modulePath}`);
  }
  if (!networkOwners.has(file) && /\bfetch\s*\(|\bnew\s+WebSocket\s*\(/.test(source)) {
    failures.push(`${relative(file)} creates a network connection outside the Direct transport boundary`);
  }
  const apiRoutes = source.match(/["'`]\/api\/[^"'`\s]*/g) ?? [];
  for (const route of apiRoutes) {
    failures.push(`${relative(file)} owns Control Plane user API route ${route}; move it to @task-handoff/control-plane-client`);
  }
}

const businessRoots = ['ai-sessions', 'app-sessions', 'browser', 'directories', 'instances', 'nodes', 'triggers'];
for (const directory of businessRoots.map((name) => path.join(root, 'src', name))) {
  for (const file of sourceFiles(directory)) {
    const source = fs.readFileSync(file, 'utf8');
    if (/cloud-relay|RelayControlPlaneTransport|isDirectMobileControlPlaneProfile|access\.kind/.test(source)) {
      failures.push(`${relative(file)} branches business behavior by Control Plane access kind`);
    }
  }
}

for (const file of sourceFiles(path.join(root, 'src', 'browser'))) {
  const source = fs.readFileSync(file, 'utf8');
  if (/\btoken\b|proxyPort|socksPort|relayUrl|prepareBrowserContext/.test(source)) {
    failures.push(`${relative(file)} crosses the native Browser credential or proxy boundary`);
  }
  if (/task-handoff-browser/.test(source) && !/TaskHandoffBrowserView/.test(source)) {
    failures.push(`${relative(file)} imports the native Browser data-plane API outside the Control Plane boundary`);
  }
}

const bundleIndex = process.argv.indexOf('--bundle-dir');
if (bundleIndex >= 0) {
  const bundleDir = path.resolve(process.cwd(), process.argv[bundleIndex + 1] || '');
  if (!fs.existsSync(bundleDir)) failures.push(`bundle directory does not exist: ${bundleDir}`);
  else {
    const forbiddenBundlePatterns = [
      ['NodeAgentTransport', /NodeAgentTransport/],
      ['nodeCredential', /nodeCredential/],
      ['relayEndpoint', /relayEndpoint/],
      // The Coordinator-signed grant legitimately carries the public access-ticket
      // identifier. Only reject the ticket object itself, not its `accessTicketId` field.
      ['accessTicket', /accessTicket(?!Id)/],
      ['/api/controlled-instances/:id/start', /\/api\/controlled-instances\/:id\/start/],
      ['/api/controlled-instances/:id/stop', /\/api\/controlled-instances\/:id\/stop/],
      ['/api/controlled-instances/:id/restart', /\/api\/controlled-instances\/:id\/restart/],
      ['/api/nodes/:id/pairing', /\/api\/nodes\/:id\/pairing/],
      ['/api/nodes/:id/updates/apply', /\/api\/nodes\/:id\/updates\/apply/],
    ];
    for (const file of sourceFiles(bundleDir, new Set(['.js', '.json', '.map', '.hbc']))) {
      const source = fs.readFileSync(file, 'utf8');
      for (const [token, pattern] of forbiddenBundlePatterns) {
        if (pattern.test(source)) failures.push(`${relative(file)} contains forbidden bundle token ${token}`);
      }
    }
  }
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log('Mobile dependency, network, and bundle boundaries are valid.');
}

function sourceFiles(directory, extensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs'])) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(target, extensions);
    return extensions.has(path.extname(entry.name)) ? [target] : [];
  });
}

function relative(file) {
  return path.relative(root, file);
}
