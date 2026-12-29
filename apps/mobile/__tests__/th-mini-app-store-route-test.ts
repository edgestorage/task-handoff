import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');

function read(relativePath: string) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

test('instance detail routes to the store even when no TH Mini Apps are installed yet', () => {
  const detail = read('src/instances/InstanceDetailScreen.tsx');
  const content = read('src/instances/InstanceDetailContent.tsx');
  const nativeContent = read('src/instances/InstanceDetailContent.ios.tsx');
  const types = read('src/instances/instance-detail-content-types.ts');

  expect(detail).toContain("'/instances/[instanceId]/th-mini-app-store' as never");
  expect(detail).toContain('onOpenThMiniAppStore={() => router.push');
  expect(types).toContain('onOpenThMiniAppStore(): void');
  expect(content).toContain('props.onOpenThMiniAppStore');
  expect(content).toContain("t('thMiniApps.store.open')");
  expect(content).not.toContain('props.thMiniAppsAvailable && (props.thMiniApps.length');
  expect(nativeContent).toContain('props.onOpenThMiniAppStore');
  expect(nativeContent).toContain("t('thMiniApps.store.open')");
  expect(nativeContent).not.toContain('props.thMiniAppsAvailable && (props.thMiniApps.length');
});

test('registers the standalone store route and screen without package URL inputs', () => {
  const layout = read('app/_layout.tsx');
  const route = read('app/instances/[instanceId]/th-mini-app-store.tsx');
  const screen = read('src/th-mini-apps/ThMiniAppStoreScreen.tsx');
  const model = read('src/th-mini-apps/store-model.ts');

  expect(layout).toContain('name="instances/[instanceId]/th-mini-app-store"');
  expect(layout.split('\n').find((line) => line.includes('name="instances/[instanceId]/th-mini-app-store"')))
    .toContain("t('thMiniApps.store.title')");
  expect(route).toContain("from '../../../src/th-mini-apps/ThMiniAppStoreScreen'");
  expect(route).toContain('<ThMiniAppStoreScreen');

  expect(`${screen}\n${model}`).not.toMatch(/packageUrl|package\.url/u);
  expect(screen).toContain('Crypto.randomUUID()');
  expect(screen).toContain('thMiniAppStoreInstallPayload');
  expect(screen).toContain("thMiniAppStoreErrorCode(cause) === 'TH_MINI_APP_STORE_LOCAL_MODIFICATIONS'");
  expect(model).toContain('clientRequestId');
  expect(model).toContain('expectedRevision');
  expect(model).toContain('overwriteLocalChanges');
  expect(model).toContain("from '@task-handoff/protocol/th-mini-app-catalog'");
});
