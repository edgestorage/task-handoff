import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');

function read(relativePath: string) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

test('instance detail, apps and session resources share the mobile launch routes', () => {
  const detail = read('src/instances/InstanceDetailScreen.tsx');
  const content = read('src/instances/InstanceDetailContent.tsx');
  const nativeContent = read('src/instances/InstanceDetailContent.ios.tsx');

  expect(detail).toContain('mobileThMiniAppsAvailable');
  expect(detail).toContain('useInstanceThMiniApps');
  expect(detail).toContain('openThMiniApp(instanceId, app.id)');
  expect(read('src/app-sessions/AppSessionList.tsx')).toContain('<ThMiniAppEntry');
  const resources = read('src/ai-sessions/SessionResourcePanel.tsx');
  expect(resources).toContain('openThMiniAppCatalog(instanceId)');
  expect(resources).toContain('openThMiniApp(instanceId, target.id, { controlPlaneId, sessionId })');
  expect(detail).not.toContain('appSessions');
  expect(content).toContain('props.onOpenThMiniApp(app)');
  expect(nativeContent).toContain('props.onOpenThMiniApp(app)');

  const references = sourceFiles(path.join(root, 'src'))
    .filter((file) => fs.readFileSync(file, 'utf8').includes('/th-mini-apps/[instanceId]/[appId]'))
    .map((file) => path.relative(root, file));
  expect(references).toEqual([path.join('src', 'th-mini-apps', 'launch.ts')]);
});

test('the standalone th-mini-app route is registered without creating an App Session', () => {
  const layout = read('app/_layout.tsx');
  const route = read('app/th-mini-apps/[instanceId]/[appId].tsx');
  const screen = read('src/th-mini-apps/ThMiniAppScreen.tsx');

  expect(layout).toContain('name="th-mini-apps/[instanceId]/[appId]"');
  expect(layout.split('\n').find((line) => line.includes('name="th-mini-apps/[instanceId]/[appId]"')))
    .not.toContain('iosTransparentHeaderOptions');
  expect(route).toContain("from '../../../src/th-mini-apps/ThMiniAppScreen'");
  expect(route).toContain('<ThMiniAppScreen');
  expect(screen).not.toMatch(/appSessions|app-sessions|launchAppSession/u);
});

test('the mobile renderer is restricted to frontend package delivery', () => {
  const renderer = read('src/th-mini-apps/ThMiniAppRenderer.tsx');
  const frontendPackage = read('src/th-mini-apps/frontend-package.ts');
  const appConfig = JSON.parse(read('app.json')) as { expo: { orientation?: string } };

  expect(renderer).toContain('materializeThMiniAppFrontend');
  expect(renderer).toContain('createThMiniAppWebViewBootstrapScript');
  expect(renderer).toContain("edges={['left', 'right']}");
  expect(frontendPackage).toContain("Pick<ControlPlaneThMiniAppsApi, 'frontend' | 'frontendFile'>");
  expect(`${renderer}\n${frontendPackage}`).not.toMatch(/instanceFile|instanceArtifact|readInstancePackage|downloadInstance/u);
  expect(appConfig.expo.orientation).toBe('default');
});

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(target);
    return /\.(?:ts|tsx|js|jsx)$/u.test(entry.name) ? [target] : [];
  });
}
