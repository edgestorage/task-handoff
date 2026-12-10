import fs from 'node:fs';
import path from 'node:path';

const detail = fs.readFileSync(path.join(__dirname, '..', 'src', 'ai-sessions', 'AiSessionDetailScreen.tsx'), 'utf8');
const route = fs.readFileSync(path.join(__dirname, '..', 'app', 'sessions', '[instanceId]', '[sessionId]', 'triggers.tsx'), 'utf8');

test('mobile session more menu exposes the trigger page with the live count', () => {
  expect(detail).toMatch(/id: 'triggers',\s*label: sessionTriggers\.count \? t\('triggers\.sessionTitleCount', \{ count: sessionTriggers\.count \}\) : t\('triggers\.sessionTitle'\)/);
  expect(detail).toMatch(/event === 'triggers'\) router\.push\(\{ pathname: '\/sessions\/\[instanceId\]\/\[sessionId\]\/triggers'/);
  expect(detail).toMatch(/directoryTriggerCapabilities\(instance\?\.capabilities\)\.sessionTriggers/);
  expect(detail).toMatch(/sessionTriggersAvailable/);
  expect(detail).toMatch(/testID="session-trigger-toggle"/);
  expect(detail).toMatch(/identifier: 'session-triggers'/);
  expect(detail).toMatch(/activeSessionTriggerKeys\.has\(sessionTriggerPresenceKey\(instanceId, sessionId\)\)/);
});

test('mobile session trigger page uses the scoped session store and does not add composer controls', () => {
  expect(route).toMatch(/useSessionTriggers\(instanceId, sessionId\)/);
  expect(route).toMatch(/<ScrollView contentContainerStyle=\{styles\.content\}/);
  expect(route).not.toMatch(/TextInput/);
  expect(route).not.toMatch(/composer/i);
  expect(route).toMatch(/sessionTriggers\.triggers\.map/);
});

test('mobile session trigger page has no separate approval flow', () => {
  expect(route).not.toMatch(/pending-approval|sessionTriggers\.approve|triggers\.approve|triggers\.reject/);
  expect(route).toMatch(/mobileTriggerDirectory/);
  expect(route).toMatch(/mobileTriggerTemplateAvailable/);
  expect(route).not.toMatch(/item\.config/);
});
