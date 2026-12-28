const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

const {
  buildDesktopApplicationMenuTemplate,
  desktopApplicationMenuLabels,
  desktopApplicationMenuZoomStep,
  installDesktopApplicationMenu,
  installDesktopEditContextMenu,
} = require("../src/desktop-application-menu.cjs");
const {
  DESKTOP_ZOOM_MAX_PERCENT,
  DESKTOP_ZOOM_MIN_PERCENT,
} = require("../src/desktop-zoom.cjs");

function fakeWindow(contents) {
  const calls = [];
  return {
    calls,
    isDestroyed: () => false,
    isFullScreen: () => false,
    setFullScreen: (value) => calls.push(["setFullScreen", value]),
    webContents: {
      isDestroyed: () => false,
      reload: () => calls.push(["reload"]),
      reloadIgnoringCache: () => calls.push(["reloadIgnoringCache"]),
      toggleDevTools: () => calls.push(["toggleDevTools"]),
      getZoomFactor: () => contents?.factor ?? 1,
      setZoomFactor: (value) => {
        if (contents) contents.factor = value;
        calls.push(["setZoomFactor", value]);
      },
    },
  };
}

function viewMenu(template) {
  return template.find((item) => item.label === "View" || item.label === "视图").submenu;
}

test("application menu actions always target the provided Control Plane window", () => {
  const window = fakeWindow();
  const template = buildDesktopApplicationMenuTemplate({
    platform: "darwin",
    locale: "en-US",
    getWindow: () => window,
  });
  const menu = viewMenu(template);

  menu.find((item) => item.label === "Reload").click();
  menu.find((item) => item.label === "Force Reload").click();
  menu.find((item) => item.label === "Toggle Developer Tools").click();
  menu.find((item) => item.label === "Actual Size").click();
  menu.find((item) => item.label === "Zoom In").click();
  menu.find((item) => item.label === "Zoom Out").click();

  assert.deepEqual(window.calls, [
    ["reload"],
    ["reloadIgnoringCache"],
    ["toggleDevTools"],
    ["setZoomFactor", 1],
    ["setZoomFactor", 1.05],
    ["setZoomFactor", 0.95],
  ]);

  menu.find((item) => item.label === "Toggle Full Screen").click();
  assert.deepEqual(window.calls.at(-1), ["setFullScreen", true]);
});

test("zoom menu items change the zoom factor by five percent per step", () => {
  const contents = { factor: 1 };
  const window = fakeWindow(contents);
  const menu = viewMenu(
    buildDesktopApplicationMenuTemplate({
      platform: "darwin",
      locale: "en-US",
      getWindow: () => window,
    }),
  );
  const zoomIn = menu.find((item) => item.label === "Zoom In");
  const zoomOut = menu.find((item) => item.label === "Zoom Out");

  zoomIn.click();
  zoomIn.click();
  assert.ok(Math.abs(contents.factor - 1.1) < 1e-9, `expected 1.1, got ${contents.factor}`);

  zoomOut.click();
  assert.ok(Math.abs(contents.factor - 1.05) < 1e-9, `expected 1.05, got ${contents.factor}`);

  const maxed = fakeWindow({ factor: DESKTOP_ZOOM_MAX_PERCENT / 100 });
  const maxedMenu = viewMenu(
    buildDesktopApplicationMenuTemplate({
      platform: "darwin",
      locale: "en-US",
      getWindow: () => maxed,
    }),
  );
  maxedMenu.find((item) => item.label === "Zoom In").click();
  assert.equal(maxed.webContents.getZoomFactor(), DESKTOP_ZOOM_MAX_PERCENT / 100);

  const minned = fakeWindow({ factor: DESKTOP_ZOOM_MIN_PERCENT / 100 });
  const minnedMenu = viewMenu(
    buildDesktopApplicationMenuTemplate({
      platform: "darwin",
      locale: "en-US",
      getWindow: () => minned,
    }),
  );
  minnedMenu.find((item) => item.label === "Zoom Out").click();
  assert.equal(minned.webContents.getZoomFactor(), DESKTOP_ZOOM_MIN_PERCENT / 100);
});

test("zoom menu actions publish the resulting shared zoom state", () => {
  const events = [];
  const window = fakeWindow({ factor: 1 });
  const menu = viewMenu(
    buildDesktopApplicationMenuTemplate({
      platform: "darwin",
      locale: "en-US",
      getWindow: () => window,
      onZoomChanged: (state, contents) => events.push({ state, contents }),
    }),
  );

  menu.find((item) => item.label === "Zoom In").click();
  menu.find((item) => item.label === "Zoom Out").click();
  menu.find((item) => item.label === "Actual Size").click();

  assert.equal(events.length, 3);
  assert.equal(events[0].contents, window.webContents);
  assert.ok(Math.abs(events[0].state.factor - 1.05) < 1e-9);
  assert.equal(events[0].state.level, desktopApplicationMenuZoomStep);
  assert.equal(events[0].state.canZoomIn, true);
  assert.equal(events[0].state.canZoomOut, true);
  assert.equal(events[1].state.factor, 1);
  assert.equal(events[1].state.level, 0);
  assert.equal(events[2].state.factor, 1);
  assert.equal(events[2].state.level, 0);
});

test("application menu resolves the active Control Plane window at click time", () => {
  const first = fakeWindow();
  const second = fakeWindow();
  let active = first;
  const template = buildDesktopApplicationMenuTemplate({
    platform: "linux",
    locale: "zh-CN",
    getWindow: () => active,
  });

  viewMenu(template).find((item) => item.label === "切换开发者工具").click();
  active = second;
  viewMenu(template).find((item) => item.label === "切换开发者工具").click();

  assert.deepEqual(first.calls, [["toggleDevTools"]]);
  assert.deepEqual(second.calls, [["toggleDevTools"]]);
});

test("application menu labels follow the desktop locale", () => {
  assert.equal(desktopApplicationMenuLabels("zh-CN").toggleDeveloperTools, "切换开发者工具");
  assert.equal(desktopApplicationMenuLabels("en-US").toggleDeveloperTools, "Toggle Developer Tools");
});

test("edit context menu follows the clicked frame and current editor capabilities", () => {
  const window = { webContents: Object.assign(new EventEmitter(), { ipc: { handle() {} } }), isDestroyed: () => false };
  const popups = [];
  const Menu = {
    buildFromTemplate: (template) => ({ popup: (options) => popups.push({ template, options }) }),
  };
  installDesktopEditContextMenu({ window, Menu, locale: "zh-CN" });
  const frame = {};
  const open = (params) => window.webContents.emit("context-menu", {}, { frame, menuSourceType: "mouse", ...params });
  open({ isEditable: false });
  assert.equal(popups.length, 0);

  const editFlags = {
    canUndo: true, canRedo: false, canCut: false, canCopy: false,
    canPaste: true, canDelete: false, canSelectAll: true,
  };
  open({ isEditable: true, editFlags });
  assert.equal(popups[0].options.window, window);
  assert.equal(popups[0].options.frame, frame);
  assert.equal(popups[0].options.sourceType, "mouse");
  assert.deepEqual(popups[0].template.filter((item) => item.role), [
    { role: "undo", label: "撤销", enabled: true },
    { role: "redo", label: "重做", enabled: false },
    { role: "cut", label: "剪切", enabled: false },
    { role: "copy", label: "复制", enabled: false },
    { role: "paste", label: "粘贴", enabled: true },
    { role: "delete", label: "删除", enabled: false },
    { role: "selectAll", label: "全选", enabled: true },
  ]);

  open({ isEditable: true, editFlags: { ...editFlags, canCut: true, canCopy: true, canDelete: true, canPaste: false } });
  assert.deepEqual(popups[1].template.filter((item) => item.enabled).map((item) => item.role),
    ["undo", "cut", "copy", "delete", "selectAll"]);
});

test("only the originating main frame can open the terminal selection menu and confirm the insertion", async () => {
  const frame = {};
  let open;
  let popup;
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    ipc: { handle(channel, handler) {
      assert.equal(channel, "task-handoff:terminal-selection-menu");
      open = handler;
    } },
  });
  const window = { webContents, isDestroyed: () => false };
  const Menu = { buildFromTemplate: (items) => ({ popup: (options) => { popup = { items, options }; } }) };
  installDesktopEditContextMenu({ window, Menu, locale: "zh-CN" });
  assert.equal(await open({ senderFrame: {} }), false);
  assert.equal(popup, undefined);
  const accepted = open({ senderFrame: frame }, { canUndo: true });
  assert.equal(popup.options.frame, frame);
  assert.equal(popup.options.window, window);
  assert.equal(popup.items[0].label, "添加到 Composer");
  assert.equal(desktopApplicationMenuLabels("en-US").addToComposer, "Add to Composer");
  assert.deepEqual(popup.items.filter((item) => item.role).map((item) => item.role),
    ["undo", "redo", "cut", "copy", "paste", "delete", "selectAll"]);
  popup.options.callback();
  popup.items[0].click();
  assert.equal(await accepted, true);
  const dismissed = open({ senderFrame: frame });
  popup.options.callback();
  assert.equal(await dismissed, false);
});

test("installing the application menu replaces Electron's focus-dependent default menu", () => {
  const installed = [];
  installDesktopApplicationMenu({
    Menu: {
      buildFromTemplate: (template) => template,
      setApplicationMenu: (menu) => installed.push(menu),
    },
    platform: "darwin",
    locale: "en-US",
    getWindow: () => fakeWindow(),
  });

  assert.equal(installed.length, 1);
  assert.equal(installed[0][0].role, "appMenu");
  assert.equal(viewMenu(installed[0]).some((item) => item.role === "viewMenu"), false);
});
