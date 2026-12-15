import { render } from '@testing-library/react-native';

import { AiSessionMarks } from '../src/ai-sessions/AiSessionMarks';

test('renders pin, trigger, color, and unread marks in the shared order', async () => {
  const screen = await render(<AiSessionMarks pinned tags={['red', 'green']} triggered unread />);

  expect(screen.getAllByRole('image').map((node) => node.props.accessibilityLabel)).toEqual([
    'Pinned session',
    'Has an active trigger',
    'Color tags: Red, Green',
    'Unread',
  ]);
});

test('omits the marker container when no markers are present', async () => {
  const screen = await render(<AiSessionMarks />);

  expect(screen.queryByTestId('session-marks')).toBeNull();
});
