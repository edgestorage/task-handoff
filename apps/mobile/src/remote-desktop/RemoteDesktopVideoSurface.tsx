import { Platform, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { RTCView } from 'react-native-webrtc';

import RemoteDesktopSurface from '../../modules/task-handoff-remote-desktop/src/RemoteDesktopSurface';
import type { RemoteDesktopSize } from './geometry';
import type { RemoteDesktopSnapshot } from './types';

export function RemoteDesktopVideoSurface({
  onStreamSizeChange,
  snapshot,
  style = StyleSheet.absoluteFill,
}: {
  onStreamSizeChange?(size: RemoteDesktopSize): void;
  snapshot: RemoteDesktopSnapshot;
  style?: StyleProp<ViewStyle>;
}) {
  const fallback = snapshot.path === 'websocket';
  return <>
    {snapshot.streamURL && (!fallback || Platform.OS === 'ios') ? <RTCView
      mirror={false}
      objectFit="contain"
      onDimensionsChange={(event) => {
        const { width, height } = event.nativeEvent;
        if (Platform.OS === 'ios' && width === 2 && height === 2) return;
        if (width > 0 && height > 0) onStreamSizeChange?.({ width, height });
      }}
      streamURL={snapshot.streamURL}
      style={style}
    /> : null}
    {fallback ? <RemoteDesktopSurface style={style} /> : null}
  </>;
}
