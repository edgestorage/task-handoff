import { useLocalSearchParams } from 'expo-router';

import { ThMiniAppStoreScreen } from '../../../src/th-mini-apps/ThMiniAppStoreScreen';

export default function ThMiniAppStoreRoute() {
  const params = useLocalSearchParams<{ instanceId: string }>();
  const instanceId = Array.isArray(params.instanceId) ? params.instanceId[0] || '' : params.instanceId || '';
  return <ThMiniAppStoreScreen instanceId={instanceId} />;
}
