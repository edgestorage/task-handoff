const tapWindow = 350;

export function createDoubleShiftGesture() {
  let pressed;
  let releasedAt;

  function reset() {
    pressed = undefined;
    releasedAt = undefined;
  }

  return {
    reset,
    input({ type, key, code, blocked, repeat, now }) {
      if (blocked || key !== "Shift" || (code !== "ShiftLeft" && code !== "ShiftRight")) {
        reset();
        return false;
      }
      if (type === "down") {
        if (repeat || pressed) reset();
        else pressed = { code, now };
        return false;
      }
      if (pressed?.code !== code || now - pressed.now > tapWindow) {
        reset();
        return false;
      }
      pressed = undefined;
      if (releasedAt !== undefined && now - releasedAt <= tapWindow) {
        reset();
        return true;
      }
      releasedAt = now;
      return false;
    },
  };
}
