import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { PRODUCT_DOCS_ORIGIN, PRODUCT_REPOSITORY_URL, PRODUCT_WEBSITE_URL, productDocsUrl } from "../src/lib/productLinks.ts";

const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

test("web topbar groups account, settings, and sign-out actions under the user menu", () => {
  const desktopBranch = workbench.slice(workbench.indexOf('<template v-if="desktopBridge">'), workbench.indexOf('<DropdownMenu v-else>'));
  assert.match(desktopBranch, /toggleSettings/);
  assert.doesNotMatch(desktopBranch, /auth\.signOut|signOut|LogOut/);
  assert.match(workbench, /class="control-plane-user-trigger"/);
  assert.match(workbench, /@select="openAccountSecurity"/);
  assert.match(workbench, /<AccountSecurityDialog v-model:open="accountSecurityOpen"/);
  assert.match(workbench, /<DropdownMenuItem @select="openSettings\(\)">/);
  assert.match(workbench, /control-plane-user-menu-sign-out[\s\S]*@select="signOut"/);
  assert.match(workbench, /user\?\.displayName[\s\S]*user\?\.primaryUsername[\s\S]*navigation\.user/);
  assert.match(workbench, /setQueryData\(\["auth-session"\], signedOutAuthSession\(currentSession\)\)/);
  assert.doesNotMatch(workbench, /queryClient\.clear\(\);\s*await queryClient\.invalidateQueries\(\{ queryKey: \["auth-session"\] \}\)/);
});

test("web user menu groups the shared appearance and language controls between help and sign-out", () => {
  const userMenu = workbench.match(/<DropdownMenuContent class="control-plane-user-menu"[\s\S]*?<\/DropdownMenuContent>/)?.[0] ?? "";
  assert.match(userMenu, /<ScrollArea class="control-plane-user-menu-scroll"[^>]*:horizontal="false"/);
  assert.match(userMenu, /navigation\.help[\s\S]*?<\/DropdownMenuSub>\s*<DropdownMenuSeparator \/>\s*<WorkbenchPreferenceMenuItems \/>\s*<DropdownMenuSeparator v-if="authSession\.data\.value\?\.enabled" \/>[\s\S]*?@select="signOut"/);
});

test("web user menu exposes help links for website, docs, and GitHub", () => {
  const userMenu = workbench.slice(
    workbench.indexOf('<DropdownMenuContent class="control-plane-user-menu"'),
    workbench.indexOf("</DropdownMenuContent>", workbench.indexOf('<DropdownMenuContent class="control-plane-user-menu"')),
  );
  assert.match(userMenu, /<DropdownMenuSub>[\s\S]*navigation\.help[\s\S]*DropdownMenuSubContent/);
  assert.match(userMenu, /openHelpLink\(PRODUCT_WEBSITE_URL\)[\s\S]*navigation\.helpLinks\.website/);
  assert.match(userMenu, /openHelpLink\(productDocsUrl\)[\s\S]*navigation\.helpLinks\.docs/);
  assert.match(userMenu, /openHelpLink\(PRODUCT_REPOSITORY_URL\)[\s\S]*navigation\.helpLinks\.github/);
});

test("help links target the official website, localized docs, and repository", () => {
  assert.equal(PRODUCT_WEBSITE_URL, "https://thandoff.com/");
  assert.equal(PRODUCT_DOCS_ORIGIN, "https://docs.thandoff.com");
  assert.equal(productDocsUrl("zh-CN"), "https://docs.thandoff.com/zh/");
  assert.equal(productDocsUrl("en-US"), "https://docs.thandoff.com/en/");
  assert.equal(PRODUCT_REPOSITORY_URL, "https://github.com/edgestorage/task-handoff");
});
