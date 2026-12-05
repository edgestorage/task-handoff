import { useLocalSearchParams } from 'expo-router';

import { MarkdownDemoScreen } from '../src/markdown-demo/MarkdownDemoScreen';

export default function MarkdownDemoRoute() {
  const { fixture, run, stream } = useLocalSearchParams<{ fixture?: string; run?: string; stream?: string }>();
  return (
    <MarkdownDemoScreen
      autoStream={stream === '1'}
      initialFixture={fixture === 'long' ? 'long' : 'default'}
      key={`${fixture ?? 'default'}:${stream ?? '0'}:${run ?? ''}`}
    />
  );
}
