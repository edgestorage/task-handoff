import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");

test("the desktop composer places the session trigger entry immediately after permissions", () => {
  const permission = composer.indexOf('class="ai-session-composer__permission-trigger"');
  const trigger = composer.indexOf('class="ai-session-composer__session-trigger-trigger"');
  assert.ok(permission >= 0);
  assert.ok(trigger > permission);
  assert.ok(trigger - permission < 4_000);
  assert.match(composer, /v-if="sessionTriggers"[\s\S]*class="ai-session-composer__session-trigger-trigger"/);
  assert.match(composer, /class="ai-session-composer__session-trigger-trigger"[\s\S]{0,300}<Zap :size="16" \/>/);
  assert.match(composer, /:class="\{ 'has-count': sessionTriggers\.length \}"/);
  assert.doesNotMatch(composer, /<Bolt\b/);
  assert.match(composer, /ai-session-composer__session-trigger-count[^>]*>\{\{ sessionTriggers\.length \}\}/);
  assert.match(composer, /t\('triggers\.session\.entry', \{ count: sessionTriggers\.length \}\)/);
  assert.match(composer, /t\("triggers\.session\.applyTemplate"\)/);
  assert.doesNotMatch(composer, /session-trigger[\s\S]{0,500}@click="[^"]*send/i);
  assert.match(composer, /\.ai-session-composer__session-trigger-trigger \{[\s\S]*?width: 32px;[\s\S]*?height: 32px;[\s\S]*?padding: 0;/);
  assert.match(composer, /\.ai-session-composer__session-trigger-trigger\.has-count \{[\s\S]*?width: auto;[\s\S]*?padding: 0 9px;/);
});

test("the session panel reads session triggers from the scoped store instead of the global directory", () => {
  assert.match(panel, /import \{ useSessionTriggers \} from "\.\.\/useSessionTriggers"/);
  assert.match(panel, /const selectedSessionTriggers = useSessionTriggers\(computed\(\(\) => selectedSession\.value \? \{/);
  assert.match(panel, /selectedSessionTriggers\.count\.value/);
  assert.match(panel, /selectedSessionTriggers\.triggers\.value/);
});

test("session trigger rows use a hover-revealed delete action", () => {
  assert.match(composer, /class="ai-session-session-trigger-menu__delete"/);
  assert.match(composer, /@click\.stop="emit\('removeSessionTrigger', trigger\.sessionTriggerId\)"/);
  assert.doesNotMatch(composer, /runSessionTriggerAction/);
  assert.match(composer, /\.ai-session-session-trigger-menu__item:hover \.ai-session-session-trigger-menu__delete/);
  assert.match(composer, /\.ai-session-session-trigger-menu__delete:is\(:hover, :focus-visible\)/);
  assert.doesNotMatch(composer, /__item:is\(:hover, :focus-within\)/);
});

test("session trigger authoring has no separate approval flow", () => {
  assert.doesNotMatch(composer, /approveSessionTrigger|pending-approval|triggers\.session\.approve|triggers\.session\.reject/);
  assert.doesNotMatch(panel, /approve-session-trigger|approveSelectedSessionTrigger|selectedSessionTriggers\.approve/);
});
