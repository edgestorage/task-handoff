/**
 * UI-side identity comparison for model selections.
 *
 * `modelName` is a display label the operator may rename at any time, so it must
 * never be the identity. `modelUpstreamName` is the stable identity and is what
 * comparisons use; the label is only a fallback for records written before the
 * identity existed. Built-in and entity sources never match, even when they
 * carry the same model names. Entity ids are compared when both sides carry one,
 * which keeps an unsaved draft (empty id) comparable to a catalog option.
 */
export type ModelSelectionRef = {
  modelEntityId?: string;
  builtinProvider?: string;
  modelName?: string;
  modelUpstreamName?: string;
};

export function modelSelectionIdentity(selection: ModelSelectionRef) {
  const identity = selection.modelUpstreamName || selection.modelName || "";
  if (selection.builtinProvider) return `builtin:${selection.builtinProvider}:${identity}`;
  if (selection.modelEntityId) return `entity:${selection.modelEntityId}:${identity}`;
  return identity;
}

export function sameModelSelectionRef(left: ModelSelectionRef, right: ModelSelectionRef) {
  const leftBuiltin = Boolean(left.builtinProvider);
  const rightBuiltin = Boolean(right.builtinProvider);
  if (leftBuiltin !== rightBuiltin) return false;
  if (leftBuiltin && rightBuiltin) {
    if (left.builtinProvider !== right.builtinProvider) return false;
    if (left.modelUpstreamName && right.modelUpstreamName) {
      return left.modelUpstreamName === right.modelUpstreamName;
    }
    const leftIdentity = left.modelUpstreamName || left.modelName;
    const rightIdentity = right.modelUpstreamName || right.modelName;
    return Boolean(leftIdentity && rightIdentity)
      && (leftIdentity === rightIdentity || left.modelName === right.modelName);
  }
  if (left.modelEntityId && right.modelEntityId && left.modelEntityId !== right.modelEntityId) return false;
  if (left.modelUpstreamName && right.modelUpstreamName) {
    return left.modelUpstreamName === right.modelUpstreamName;
  }
  const leftIdentity = modelSelectionIdentity(left);
  const rightIdentity = modelSelectionIdentity(right);
  if (!leftIdentity || !rightIdentity) return false;
  return leftIdentity === rightIdentity || left.modelName === right.modelName;
}
