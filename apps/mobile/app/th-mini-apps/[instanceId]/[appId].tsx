import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { takeMiniAppOrigin } from '../../../src/th-mini-apps/launch';

import { ThMiniAppScreen } from '../../../src/th-mini-apps/ThMiniAppScreen';

export default function ThMiniAppRoute() {
  const params = useLocalSearchParams<{ instanceId: string; appId: string; launch?: string }>();
  const instanceId = first(params.instanceId);
  const appId = first(params.appId);
  const token = first(params.launch);
  const [launch] = useState(() => ({ instanceId, appId, token, origin: takeMiniAppOrigin(instanceId, appId, token) }));
  const origin = launch.instanceId === instanceId && launch.appId === appId && launch.token === token ? launch.origin : undefined;
  return <ThMiniAppScreen appId={appId} instanceId={instanceId} origin={origin} />;
}

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || '' : value || '';
}
