import 'react-native-gesture-handler/jestSetup';
import { act, fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import { State, type PanGesture } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { iosSplitListHeaderOptions } from '../src/components/navigation-header';
import { workbenchSearchHeaderOptions } from '../src/components/WorkbenchSearchTitle';

jest.mock('expo-router', () => ({ router: { navigate: jest.fn() } }));

async function pull(translationX: number, translationY: number, state: State = State.END) {
  await act(async () => fireGestureHandler<PanGesture>(getByGestureTestId('workbench-search-pull'), [
    { state: State.BEGAN, translationX: 0, translationY: 0 },
    { state: State.ACTIVE, translationX, translationY },
    { state, translationX, translationY },
  ]));
}

beforeEach(() => jest.clearAllMocks());

test('opens search once after a committed downward pull', async () => {
  await render(workbenchSearchHeaderOptions('Instances').headerTitle());
  await pull(7, 80);
  expect(router.navigate).toHaveBeenCalledTimes(1);
  expect(router.navigate).toHaveBeenCalledWith('/workbench-search');
});

test('short, upward, horizontal and cancelled gestures do not open the search', async () => {
  await render(workbenchSearchHeaderOptions('AI Sessions').headerTitle());
  await pull(0, 28);
  await pull(0, -80);
  await pull(100, 70);
  await pull(0, 100, State.CANCELLED);
  expect(router.navigate).not.toHaveBeenCalled();
});

test('the split list header offers the same action to assistive technology', async () => {
  const screen = await render(iosSplitListHeaderOptions(false, 'Stories').headerTitle());
  const title = screen.getByRole('header', { name: 'Stories' });
  expect(title.props.accessibilityActions).toEqual([{ name: 'search', label: 'Global search' }]);
  await fireEvent(title, 'accessibilityAction', { nativeEvent: { actionName: 'search' } });
  expect(router.navigate).toHaveBeenCalledWith('/workbench-search');
});
