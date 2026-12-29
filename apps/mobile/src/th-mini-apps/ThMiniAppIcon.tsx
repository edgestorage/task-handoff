import { useEffect, useState } from 'react';
import { Image } from 'react-native';
import { loadThMiniAppIcon } from '@task-handoff/control-plane-client';
import type { ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';

export function ThMiniAppIcon({ app, size = 36 }: { app: ThMiniAppRecord; size?: number }) {
  const { colors } = useMobileTheme();
  const { api, controlPlaneId } = useMobileControlPlaneRuntime();
  const [loaded, setLoaded] = useState<{ key: string; uri: string }>();
  const key = JSON.stringify([controlPlaneId, app.instanceId, app.id, app.revision, app.icon, app.status]);
  useEffect(() => {
    if (!api || !app.icon || app.status !== 'active') return;
    const controller = new AbortController();
    void loadThMiniAppIcon(api.thMiniApps, app, controller.signal).then((uri) => {
      if (uri && !controller.signal.aborted) setLoaded({ key, uri });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [api, app, key]);
  return loaded?.key === key
    ? <Image key={key} testID={`mini-icon-${app.id}`} accessible={false} source={{ uri: loaded.uri }} resizeMode="contain"
        style={{ width: size, height: size, borderRadius: size / 5 }} onError={() => setLoaded(undefined)} />
    : <Icon color={colors.primary} name="apps-outline" size={Math.min(size, 20)} />;
}
