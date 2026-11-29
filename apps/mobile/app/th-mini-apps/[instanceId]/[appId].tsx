import { useLocalSearchParams } from 'expo-router';

import { ThMiniAppScreen } from '../../../src/th-mini-apps/ThMiniAppScreen';

export default function ThMiniAppRoute() {
  const params = useLocalSearchParams<{ instanceId: string; appId: string }>();
  return <ThMiniAppScreen appId={first(params.appId)} instanceId={first(params.instanceId)} />;
}

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || '' : value || '';
}
