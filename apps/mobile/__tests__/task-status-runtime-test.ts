import type { TaskStatusProps } from '../src/task-status/model';
import { syncTaskStatusSurfaces } from '../src/task-status/runtime.ios';

const mockUpdate = jest.fn();
const mockEnd = jest.fn();
const mockSnapshot = jest.fn();
jest.mock('../widgets/TaskStatusActivity', () => ({
  getInstances: () => [],
  start: () => ({ update: mockUpdate, end: mockEnd }),
}));
jest.mock('../widgets/TaskStatusWidget', () => ({ updateSnapshot: (props: TaskStatusProps) => mockSnapshot(props) }));

test('coalesces local streams and cancels delayed updates on completion and read', async () => {
  jest.useFakeTimers();
  try {
    const running: TaskStatusProps = { activeCount: 1, waitingCount: 0, problemCount: 0, title: 'Build', detail: 'Mac',
      message: 'First', status: 'active', statusLabel: 'Running' };
    const show = (props: TaskStatusProps) => syncTaskStatusSurfaces({ widget: props, liveActivity: props }, 'app://home');
    await show(running);
    await show({ ...running, message: 'Second' });
    await jest.advanceTimersByTimeAsync(9999);
    await show({ ...running, message: 'Third' });
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(mockUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Third' }));
    await show({ ...running, message: 'Pending' });
    const done = { ...running, status: 'idle' as const, activeCount: 0, unreadCount: 1, message: 'Final', statusLabel: 'Unread' };
    await show(done);
    expect(mockUpdate).toHaveBeenLastCalledWith(done);
    await syncTaskStatusSurfaces({ widget: { ...done, unreadCount: 0 }, endLiveActivity: true }, 'app://home');
    await jest.advanceTimersByTimeAsync(10_000);
    expect(mockEnd).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledTimes(3);
    expect(mockSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({ unreadCount: 0 }));
  } finally {
    jest.useRealTimers();
  }
});
