import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

// Mirrors packages/control-plane-ui/src/assets/th-assistant-16.svg.
const TH_ASSISTANT_PATH = 'M4 2h8v1h2v2h1v5h-1v2h-2v1H7v1H5v1H4v-3H2v-2H1V5h1V3h2zm1 4v3h1.5V6zm4.5 0v3H11V6z';

export function ThAssistantIcon({ color, size = 18 }: { color: string; size?: number }) {
  return (
    <View
      accessibilityElementsHidden
      accessible={false}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={{ height: size, width: size }}
      testID="th-assistant-icon"
    >
      <Svg height={size} viewBox="0 0 16 16" width={size}>
        <Path d={TH_ASSISTANT_PATH} fill={color} fillRule="evenodd" />
      </Svg>
    </View>
  );
}
