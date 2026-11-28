import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');

function read(relativePath: string) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

test('the mobile App entry is wired only into the instance detail page', () => {
  const detail = read('src/instances/InstanceDetailScreen.tsx');
  const content = read('src/instances/InstanceDetailContent.tsx');
  const nativeContent = read('src/instances/InstanceDetailContent.ios.tsx');

  expect(detail).toContain('supportsDirectoryMiniApps');
  expect(detail).toContain('useInstanceMiniApps');
  expect(detail).toContain("'/mini-apps/[instanceId]/[appId]' as never");
  expect(detail).not.toContain('appSessions');
  expect(content).toContain('props.onOpenMiniApp(app)');
  expect(nativeContent).toContain('props.onOpenMiniApp(app)');

  const references = sourceFiles(path.join(root, 'src'))
    .filter((file) => fs.readFileSync(file, 'utf8').includes('/mini-apps/[instanceId]/[appId]'))
    .map((file) => path.relative(root, file));
  expect(references).toEqual([path.join('src', 'instances', 'InstanceDetailScreen.tsx')]);
});

test('the standalone mini-app route is registered without creating an App Session', () => {
  const layout = read('app/_layout.tsx');
  const route = read('app/mini-apps/[instanceId]/[appId].tsx');
  const screen = read('src/mini-apps/MiniAppScreen.tsx');

  expect(layout).toContain('name="mini-apps/[instanceId]/[appId]"');
  expect(layout.split('\n').find((line) => line.includes('name="mini-apps/[instanceId]/[appId]"')))
    .not.toContain('iosTransparentHeaderOptions');
  expect(route).toContain("from '../../../src/mini-apps/MiniAppScreen'");
  expect(route).toContain('<MiniAppScreen');
  expect(screen).not.toMatch(/appSessions|app-sessions|launchAppSession/u);
});

test('the mobile renderer is restricted to frontend package delivery', () => {
  const renderer = read('src/mini-apps/MiniAppRenderer.tsx');
  const frontendPackage = read('src/mini-apps/frontend-package.ts');
  const appConfig = JSON.parse(read('app.json')) as { expo: { orientation?: string } };

  expect(renderer).toContain('materializeMiniAppFrontend');
  expect(renderer).toContain('createMiniAppWebViewBootstrapScript');
  expect(renderer).toContain("edges={['left', 'right']}");
  expect(frontendPackage).toContain("Pick<ControlPlaneMiniAppsApi, 'frontend' | 'frontendFile'>");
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
