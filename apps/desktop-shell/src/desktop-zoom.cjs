const DESKTOP_ZOOM_BASE_PERCENT = 100;
const DESKTOP_ZOOM_STEP = 5;
const DESKTOP_ZOOM_MIN_PERCENT = 50;
const DESKTOP_ZOOM_MAX_PERCENT = 200;
const DESKTOP_ZOOM_MIN_LEVEL = DESKTOP_ZOOM_MIN_PERCENT - DESKTOP_ZOOM_BASE_PERCENT;
const DESKTOP_ZOOM_MAX_LEVEL = DESKTOP_ZOOM_MAX_PERCENT - DESKTOP_ZOOM_BASE_PERCENT;

function clampDesktopZoomLevel(level) {
  if (!Number.isFinite(level)) return 0;
  const snapped = Math.round(level / DESKTOP_ZOOM_STEP) * DESKTOP_ZOOM_STEP;
  return Math.min(DESKTOP_ZOOM_MAX_LEVEL, Math.max(DESKTOP_ZOOM_MIN_LEVEL, snapped));
}

function desktopZoomStateForLevel(level) {
  const clampedLevel = clampDesktopZoomLevel(level);
  return {
    factor: (DESKTOP_ZOOM_BASE_PERCENT + clampedLevel) / 100,
    factorStep: DESKTOP_ZOOM_STEP / 100,
    level: clampedLevel,
    minLevel: DESKTOP_ZOOM_MIN_LEVEL,
    maxLevel: DESKTOP_ZOOM_MAX_LEVEL,
    step: DESKTOP_ZOOM_STEP,
    canZoomIn: clampedLevel < DESKTOP_ZOOM_MAX_LEVEL,
    canZoomOut: clampedLevel > DESKTOP_ZOOM_MIN_LEVEL,
  };
}

function getDesktopZoomState(contents, onNormalized) {
  if (!contents || typeof contents.getZoomFactor !== "function") return undefined;
  const factor = contents.getZoomFactor();
  const state = desktopZoomStateForLevel(factor * 100 - DESKTOP_ZOOM_BASE_PERCENT);
  if (typeof contents.setZoomFactor === "function" && Math.abs(factor - state.factor) > 1e-6) {
    contents.setZoomFactor(state.factor);
    onNormalized?.(contents, state);
  }
  return state;
}

function changeDesktopZoom(contents, action) {
  if (!contents || typeof contents.getZoomFactor !== "function" || typeof contents.setZoomFactor !== "function") return undefined;
  const currentLevel = clampDesktopZoomLevel(contents.getZoomFactor() * 100 - DESKTOP_ZOOM_BASE_PERCENT);
  let nextLevel;
  if (action === "in") nextLevel = Math.min(DESKTOP_ZOOM_MAX_LEVEL, currentLevel + DESKTOP_ZOOM_STEP);
  else if (action === "out") nextLevel = Math.max(DESKTOP_ZOOM_MIN_LEVEL, currentLevel - DESKTOP_ZOOM_STEP);
  else if (action === "reset") nextLevel = 0;
  else if (action && typeof action === "object" && action.type === "set" && Number.isFinite(action.level)) {
    nextLevel = clampDesktopZoomLevel(action.level);
  }
  else return undefined;
  contents.setZoomFactor((DESKTOP_ZOOM_BASE_PERCENT + nextLevel) / 100);
  return desktopZoomStateForLevel(nextLevel);
}

module.exports = {
  changeDesktopZoom,
  clampDesktopZoomLevel,
  DESKTOP_ZOOM_MAX_LEVEL,
  DESKTOP_ZOOM_MAX_PERCENT,
  DESKTOP_ZOOM_MIN_LEVEL,
  DESKTOP_ZOOM_MIN_PERCENT,
  DESKTOP_ZOOM_STEP,
  desktopZoomStateForLevel,
  getDesktopZoomState,
};
