import { useLocalSearchParams } from 'expo-router';

import { ThMiniAppCatalogScreen } from '../../../src/th-mini-apps/ThMiniAppCatalogScreen';

export default function ThMiniAppCatalogRoute() {
  const params = useLocalSearchParams<{ instanceId: string }>();
  const instanceId = Array.isArray(params.instanceId) ? params.instanceId[0] || '' : params.instanceId || '';
  return <ThMiniAppCatalogScreen key={instanceId} instanceId={instanceId} />;
}
