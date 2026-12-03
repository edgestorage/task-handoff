export const assistantPortraitActionIds = ["greet", "hop", "tilt", "blush", "yawn"] as const;

export type AssistantPortraitActionId = (typeof assistantPortraitActionIds)[number];

const durations: Record<AssistantPortraitActionId, number> = {
  greet: 640,
  hop: 660,
  tilt: 720,
  blush: 820,
  yawn: 920,
};

export function assistantPortraitActionDuration(action: AssistantPortraitActionId) {
  "worklet";
  return durations[action];
}

export function pickAssistantPortraitAction(
  random: () => number = Math.random,
  exclude?: AssistantPortraitActionId,
): AssistantPortraitActionId {
  "worklet";
  const candidates = exclude
    ? assistantPortraitActionIds.filter((action) => action !== exclude)
    : assistantPortraitActionIds;
  const index = Math.min(candidates.length - 1, Math.max(0, Math.floor(random() * candidates.length)));
  return candidates[index];
}
