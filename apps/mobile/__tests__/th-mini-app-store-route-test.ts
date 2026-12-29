import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');

function read(relativePath: string) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

test('instance detail routes to the library even when no TH Apps are installed yet', () => {
  const detail = read('src/instances/InstanceDetailScreen.tsx');
  const content = read('src/instances/InstanceDetailContent.tsx');
  const nativeContent = read('src/instances/InstanceDetailContent.ios.tsx');
  const types = read('src/instances/instance-detail-content-types.ts');

  expect(read('src/th-mini-apps/launch.ts')).toContain("'/instances/[instanceId]/th-mini-apps'");
  expect(detail).toContain('onOpenThMiniAppCatalog={() => openThMiniAppCatalog(instanceId)');
  expect(types).toContain('onOpenThMiniAppCatalog(): void');
  expect(content).toContain('props.onOpenThMiniAppCatalog');
  expect(content).toContain("t('thMiniApps.all')");
  expect(content).not.toContain('props.thMiniAppsAvailable && (props.thMiniApps.length');
  expect(nativeContent).toContain('props.onOpenThMiniAppCatalog');
  expect(nativeContent).toContain("t('thMiniApps.all')");
  expect(nativeContent).not.toContain('props.thMiniAppsAvailable && (props.thMiniApps.length');
});

test('registers the library route with a store section without package URL inputs', () => {
  const layout = read('app/_layout.tsx');
  const route = read('app/instances/[instanceId]/th-mini-apps.tsx');
  const screen = read('src/th-mini-apps/ThMiniAppStoreSection.tsx');
  const model = read('src/th-mini-apps/store-model.ts');

  expect(layout).toContain('name="instances/[instanceId]/th-mini-apps"');
  expect(route).toContain('<ThMiniAppCatalogScreen');
  expect(read('src/th-mini-apps/ThMiniAppCatalogScreen.tsx')).toContain('<ThMiniAppStoreSection');

  expect(`${screen}\n${model}`).not.toMatch(/packageUrl|package\.url/u);
  expect(screen).toContain('Crypto.randomUUID()');
  expect(screen).toContain('thMiniAppStoreInstallPayload');
  expect(screen).toContain("thMiniAppStoreErrorCode(cause) === 'TH_MINI_APP_STORE_LOCAL_MODIFICATIONS'");
  expect(model).toContain('clientRequestId');
  expect(model).toContain('expectedRevision');
  expect(model).toContain('overwriteLocalChanges');
  expect(model).toContain("from '@task-handoff/protocol/th-mini-app-catalog'");
});
