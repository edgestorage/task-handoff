const DESKTOP_ZOOM_FACTOR_STEP = 1.05;
const DESKTOP_ZOOM_LEVEL_STEP = Math.log(DESKTOP_ZOOM_FACTOR_STEP) / Math.log(1.2);
const DESKTOP_ZOOM_MIN_LEVEL = -8;
const DESKTOP_ZOOM_MAX_LEVEL = 9;

function clampDesktopZoomLevel(level) {
  if (!Number.isFinite(level)) return 0;
  return Math.min(DESKTOP_ZOOM_MAX_LEVEL, Math.max(DESKTOP_ZOOM_MIN_LEVEL, level));
}

function desktopZoomStateForLevel(level) {
  const clampedLevel = clampDesktopZoomLevel(level);
  return {
    factor: 1.2 ** clampedLevel,
    factorStep: DESKTOP_ZOOM_FACTOR_STEP,
    level: clampedLevel,
    minLevel: DESKTOP_ZOOM_MIN_LEVEL,
    maxLevel: DESKTOP_ZOOM_MAX_LEVEL,
    step: DESKTOP_ZOOM_LEVEL_STEP,
    canZoomIn: clampedLevel < DESKTOP_ZOOM_MAX_LEVEL,
    canZoomOut: clampedLevel > DESKTOP_ZOOM_MIN_LEVEL,
  };
}

function getDesktopZoomState(contents) {
  if (!contents || typeof contents.getZoomLevel !== "function") return undefined;
  return desktopZoomStateForLevel(contents.getZoomLevel());
}

function changeDesktopZoom(contents, action) {
  if (!contents || typeof contents.getZoomLevel !== "function" || typeof contents.setZoomLevel !== "function") return undefined;
  const currentLevel = clampDesktopZoomLevel(contents.getZoomLevel());
  let nextLevel;
  if (action === "in") nextLevel = Math.min(DESKTOP_ZOOM_MAX_LEVEL, currentLevel + DESKTOP_ZOOM_LEVEL_STEP);
  else if (action === "out") nextLevel = Math.max(DESKTOP_ZOOM_MIN_LEVEL, currentLevel - DESKTOP_ZOOM_LEVEL_STEP);
  else if (action === "reset") nextLevel = 0;
  else if (action && typeof action === "object" && action.type === "set" && Number.isFinite(action.level)) {
    nextLevel = clampDesktopZoomLevel(action.level);
  }
  else return undefined;
  contents.setZoomLevel(nextLevel);
  return desktopZoomStateForLevel(nextLevel);
}

module.exports = {
  changeDesktopZoom,
  clampDesktopZoomLevel,
  DESKTOP_ZOOM_FACTOR_STEP,
  DESKTOP_ZOOM_LEVEL_STEP,
  DESKTOP_ZOOM_MAX_LEVEL,
  DESKTOP_ZOOM_MIN_LEVEL,
  desktopZoomStateForLevel,
  getDesktopZoomState,
};
