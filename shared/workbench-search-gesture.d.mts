export function createDoubleShiftGesture(): {
  reset(): void;
  input(event: { type: "down" | "up"; key: string; code: string; blocked?: boolean; repeat?: boolean; now: number }): boolean;
};
