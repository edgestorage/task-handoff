const fs = require('node:fs');
const path = require('node:path');

function withDockerMountFixture(createApp) {
  return (options) => {
    const runner = options.dockerCommandRunner;
    if (!runner) return createApp(options);
    const probes = new Map();
    return createApp({ ...options, dockerCommandRunner: async (command, args, input) => {
      if (args[0] === 'context' && args[1] === 'inspect') return { stdout: 'unix:///var/run/docker.sock', stderr: '' };
      if (args[0] === 'image' && args[1] === 'ls' && args.includes('--quiet')) return { stdout: `sha256:${'a'.repeat(64)}`, stderr: '' };
      if (args[0] === 'create' && args.includes('--entrypoint=/unused')) {
        const id = require('node:crypto').randomBytes(32).toString('hex');
        probes.set(id, args.filter((arg) => arg.startsWith('type=bind')).map((arg) => arg.split(',')[1].slice(4)));
        return { stdout: id, stderr: '' };
      }
      if (args[0] === 'cp' && probes.has(args[1].split(':')[0])) {
        const sources = probes.get(args[1].split(':')[0]);
        fs.copyFileSync(path.join(sources[Number(args[1].split('/').at(-2)) - 1], 'check'), args[2]);
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'rm' && probes.delete(args.at(-1))) return { stdout: '', stderr: '' };
      return runner(command, args, input);
    } });
  };
}

module.exports = { withDockerMountFixture };
