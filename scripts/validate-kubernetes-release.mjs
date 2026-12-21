const env = process.env;

function validateRepository(value) {
  const [registry, ...parts] = value.split('/');
  const [host, port, ...extra] = registry.split(':');
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const component = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/;
  if (host.length > 253 || !host.split('.').every(part => label.test(part)) || extra.length
    || (port !== undefined && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535))
    || !parts.length || !parts.every(part => component.test(part))) {
    throw new Error('Expected a registry host and untagged repository path without credentials.');
  }
}

const chart = env.TASK_HANDOFF_CHART_OCI_REPOSITORY ?? '';
if (!chart.startsWith('oci://')) throw new Error('Chart OCI repository must start with oci://.');
if (chart.endsWith('/')) throw new Error('Chart OCI repository must not end with a slash.');
validateRepository(chart.slice('oci://'.length));
validateRepository(env.TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY ?? '');

for (const version of [env.TASK_HANDOFF_CHART_VERSION, env.TASK_HANDOFF_VERSION]) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(version ?? '');
  if (!match || [...match.slice(1, 4), ...(match[4]?.split('.') ?? [])].some(part => /^0\d+$/.test(part))) {
    throw new Error('Invalid release version.');
  }
}
