import { newSessionUsesAssistantPortrait } from '../src/ai-sessions/assistant-story-hero';

const snapshotStory = { id: 'story-assistant' };
const localAssistant = {
  status: 'available' as const,
  snapshot: { story: snapshotStory },
} as Parameters<typeof newSessionUsesAssistantPortrait>[1];

test('shows the assistant portrait only for the enabled assistant Story new-session route', () => {
  expect(newSessionUsesAssistantPortrait('story-assistant', localAssistant, true)).toBe(true);
  expect(newSessionUsesAssistantPortrait('story-other', localAssistant, true)).toBe(false);
  expect(newSessionUsesAssistantPortrait('story-assistant', localAssistant, false)).toBe(false);
  expect(newSessionUsesAssistantPortrait(undefined, localAssistant, true)).toBe(false);
  expect(newSessionUsesAssistantPortrait('story-assistant', { status: 'unavailable', reason: 'local-node-offline' }, true)).toBe(false);
});
