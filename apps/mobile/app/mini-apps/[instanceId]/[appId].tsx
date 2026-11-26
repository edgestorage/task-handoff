import { useLocalSearchParams } from 'expo-router';

import { MiniAppScreen } from '../../../src/mini-apps/MiniAppScreen';

export default function MiniAppRoute() {
  const params = useLocalSearchParams<{ instanceId: string; appId: string }>();
  return <MiniAppScreen appId={first(params.appId)} instanceId={first(params.instanceId)} />;
}

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || '' : value || '';
}
