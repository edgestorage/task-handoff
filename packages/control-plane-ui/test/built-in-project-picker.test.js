import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const nodeDetail = fs.readFileSync(new URL("../src/apps/control-plane/settings/NodeDetailPanel.vue", import.meta.url), "utf8");

test("the project picker renders related projects first, then separate built-in and user groups", () => {
  assert.match(
    panel,
    /v-for="\(group, index\) in newSessionFolderGroups"[^>]*>\s*<DropdownMenuSeparator v-if="index > 0" \/>\s*<DropdownMenuItem v-for="folder in group\.folders"/,
  );
  assert.match(panel, /partitionInstanceCwdFolders\(matchingFolders, props\.creationPinnedFolderIds\)/);
  assert.match(panel, /\{ id: "pinned", folders: pinned \},\s*\{ id: "builtin", folders: builtin \},\s*\{ id: "user", folders: user \},\s*\]\.filter\(\(group\) => group\.folders\.length > 0\)/);
  assert.doesNotMatch(panel, /session-ai-project-group-label/);
});

test("node folder settings keep built-in projects read-only", () => {
  assert.match(nodeDetail, /<template v-if="folder\.origin !== 'builtin'">[\s\S]*?renameLocalFolder[\s\S]*?removeNodeLocalFolder[\s\S]*?<\/template>/);
  assert.match(nodeDetail, /<Badge v-if="folder\.origin === 'builtin'" variant="secondary">\{\{ t\("settings\.nodeDetail\.builtinProject"\) \}\}<\/Badge>/);
  assert.match(nodeDetail, /nodeLocalFolderDisplayName\(folder, locale\)/);
});
