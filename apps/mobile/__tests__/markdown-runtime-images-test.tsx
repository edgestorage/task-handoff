import { render } from '@testing-library/react-native';
import { Text } from 'react-native';

import { MarkdownContent } from '../src/components/MarkdownContent.ios';
import { MarkdownImageContext, type MarkdownImageProps } from '../src/components/markdown-image';

jest.mock('expo', () => {
  const expo = jest.requireActual('expo');
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...expo,
    requireOptionalNativeModule: (name: string) => name === 'TaskHandoffMarkdown' ? {} : expo.requireOptionalNativeModule(name),
    requireNativeView: (name: string) => name === 'TaskHandoffMarkdown'
      ? ({ markdown }: { markdown: string }) => createElement(Text, { testID: 'native-markdown' }, markdown)
      : expo.requireNativeView(name),
  };
});

function TestImage({ name, path }: MarkdownImageProps) {
  return <Text accessibilityLabel={name}>{path}</Text>;
}

test('iOS keeps surrounding Markdown native and resolves only image nodes within the session', async () => {
  const before = '**Logo**\n\n`![sample](/tmp/example.png)`';
  const after = '[SVG](build/icon-inverted.svg)';
  const message = `${before}\n\n![Mobile](file:///tmp/a%20b.png)\n\n![Desktop](build/icon.png)\n\n${after}`;
  const screen = await render(<MarkdownImageContext.Provider value={TestImage}><MarkdownContent>{message}</MarkdownContent></MarkdownImageContext.Provider>);
  expect(screen.getAllByTestId('native-markdown').map((element) => element.props.children.trim())).toEqual([before, after]);
  expect(screen.getByLabelText('Mobile')).toHaveTextContent('/tmp/a b.png');
  expect(screen.getByLabelText('Desktop')).toHaveTextContent('build/icon.png');
  await screen.rerender(<MarkdownContent>{message}</MarkdownContent>);
  expect(screen.getByTestId('native-markdown').props.children).toBe(message);
});
