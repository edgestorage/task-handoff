import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const dock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
const storyView = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");

test("resource mention hosts emit browser targets instead of opening an unrelated tab", () => {
  assert.match(panel, /if \(reference\.kind === "browser-tab"\)[\s\S]*emit\("openBrowserTarget", target\.instanceId, target\.targetId\)/);
  assert.match(dock, /if \(reference\.kind === "browser-tab"\)[\s\S]*emit\("openBrowserTarget", target\.instanceId, target\.targetId\)/);
  assert.match(workbench, /@open-browser-target="openBrowserTarget"/);
});

test("browser mention navigation resolves the desktop target to its owning tab", () => {
  assert.match(workbench, /async function openBrowserTarget\(instanceId: string, targetId: string\) \{[\s\S]*listDesktopBrowserTabs\(instanceId\)[\s\S]*tab\.tabRef === targetId[\s\S]*desktopTab\?\.sessionKey/);
  assert.match(workbench, /storyResourceSidebar\.browserPageKeyOf\(resource\) === pageKey[\s\S]*storyResourceSidebar\.select\(storyResource\)/);
  assert.match(workbench, /tab\.source\?\.pageKey === pageKey[\s\S]*selectSession\(localTab\.key\)/);
});

test("Story forwards mention navigation back to the workbench target resolver", () => {
  assert.match(storyView, /@open-browser-target="\(instanceId, targetId\) => \$emit\('open-browser-target', instanceId, targetId\)"/);
  assert.match(storyView, /@open-app-session="\(instanceId, sessionId\) => \$emit\('open-app-session', instanceId, sessionId\)"/);
  assert.match(storyView, /@select-ai-session="\(instanceId, sessionId\) => \$emit\('select-ai-session', instanceId, sessionId\)"/);
});
