import { parseSessionSubAgentDisclosurePreferences, sessionSubAgentDisclosureScope } from '../src/ai-sessions/session-sub-agent-preferences';

test('sub-agent disclosure preferences are scoped by instance and session', () => {
  const scope = sessionSubAgentDisclosureScope('instance-a', 'session-b');
  expect(scope).toBe('["instance-a","session-b"]');
  expect(parseSessionSubAgentDisclosurePreferences(JSON.stringify({
    version: 1,
    expandedByScope: { [scope]: false },
  }))).toEqual({ expandedByScope: { [scope]: false } });
});

test('sub-agent disclosure preferences ignore invalid scopes and values', () => {
  expect(parseSessionSubAgentDisclosurePreferences(JSON.stringify({
    version: 1,
    expandedByScope: {
      not_json: true,
      '["instance-a"]': true,
      '["instance-a","session-b"]': 'false',
      '["instance-c","session-d"]': true,
    },
  }))).toEqual({ expandedByScope: { '["instance-c","session-d"]': true } });
  expect(parseSessionSubAgentDisclosurePreferences('{"version":2,"expandedByScope":{}}')).toBeUndefined();
});
