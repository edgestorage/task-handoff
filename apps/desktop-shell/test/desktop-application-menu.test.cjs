const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildDesktopApplicationMenuTemplate,
  desktopApplicationMenuLabels,
  desktopApplicationMenuZoomLevelStep,
  installDesktopApplicationMenu,
} = require("../src/desktop-application-menu.cjs");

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
      getZoomLevel: () => contents?.zoomLevel ?? 0,
      setZoomLevel: (value) => {
        if (contents) contents.zoomLevel = value;
        calls.push(["setZoomLevel", value]);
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
    ["setZoomLevel", 0],
    ["setZoomLevel", desktopApplicationMenuZoomLevelStep],
    ["setZoomLevel", -desktopApplicationMenuZoomLevelStep],
  ]);

  menu.find((item) => item.label === "Toggle Full Screen").click();
  assert.deepEqual(window.calls.at(-1), ["setFullScreen", true]);
});

test("zoom menu items change the zoom factor by 1.05 per step", () => {
  const contents = { zoomLevel: 0 };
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
  const factor = () => 1.2 ** contents.zoomLevel;

  zoomIn.click();
  zoomIn.click();
  assert.ok(Math.abs(factor() - 1.05 ** 2) < 1e-9, `expected 1.1025, got ${factor()}`);

  zoomOut.click();
  assert.ok(Math.abs(factor() - 1.05) < 1e-9, `expected 1.05, got ${factor()}`);

  const maxed = fakeWindow({ zoomLevel: 9 });
  const maxedMenu = viewMenu(
    buildDesktopApplicationMenuTemplate({
      platform: "darwin",
      locale: "en-US",
      getWindow: () => maxed,
    }),
  );
  maxedMenu.find((item) => item.label === "Zoom In").click();
  assert.equal(maxed.webContents.getZoomLevel(), 9);

  const minned = fakeWindow({ zoomLevel: -8 });
  const minnedMenu = viewMenu(
    buildDesktopApplicationMenuTemplate({
      platform: "darwin",
      locale: "en-US",
      getWindow: () => minned,
    }),
  );
  minnedMenu.find((item) => item.label === "Zoom Out").click();
  assert.equal(minned.webContents.getZoomLevel(), -8);
});

test("zoom menu actions publish the resulting shared zoom state", () => {
  const events = [];
  const window = fakeWindow({ zoomLevel: 0 });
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
  assert.equal(events[0].state.level, desktopApplicationMenuZoomLevelStep);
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
