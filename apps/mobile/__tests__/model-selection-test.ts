import type { AiSessionModelGroup } from '@task-handoff/control-plane-client';
import {
  findModelOption,
  modelSelectionFromOption,
  modelSelectionLabel,
  resolveAiSessionCreationModelSelection,
  resolveModelSelection,
  sameModelSelection,
} from '../src/ai-sessions/model-selection';

const modelGroups: AiSessionModelGroup[] = [{
  modelEntityId: 'provider-one',
  providerName: 'Provider One',
  models: [
    { modelEntityId: 'provider-one', modelName: 'fast', modelUpstreamName: 'provider-model-a', providerName: 'Provider One' },
    { modelEntityId: 'provider-one', modelName: 'smart', modelUpstreamName: 'provider-model-b', providerName: 'Provider One' },
  ],
}];

test('selections match by upstream identity after a display label rename', () => {
  expect(sameModelSelection(modelGroups[0].models[1], { modelEntityId: 'provider-one', modelName: 'old-smart', modelUpstreamName: 'provider-model-b' })).toBe(true);
  expect(sameModelSelection(modelGroups[0].models[0], { modelEntityId: 'provider-one', modelName: 'old-smart', modelUpstreamName: 'provider-model-b' })).toBe(false);
});

test('legacy selections without an upstream name fall back to the label', () => {
  expect(sameModelSelection(modelGroups[0].models[0], { modelEntityId: 'provider-one', modelName: 'fast' })).toBe(true);
  expect(sameModelSelection(modelGroups[0].models[1], { modelEntityId: 'provider-one', modelName: 'fast' })).toBe(false);
});

test('a stored selection is relabelled to the current catalog label', () => {
  const stored = { modelEntityId: 'provider-one', modelName: 'old-smart', modelUpstreamName: 'provider-model-b' };
  expect(resolveModelSelection(modelGroups, stored)).toEqual({ modelEntityId: 'provider-one', modelName: 'smart', modelUpstreamName: 'provider-model-b' });
  expect(modelSelectionLabel(modelGroups, stored)).toBe('smart');
});

test('a selection missing from the catalog resolves to undefined but keeps its stored label', () => {
  const stored = { modelEntityId: 'provider-one', modelName: 'gone', modelUpstreamName: 'provider-model-gone' };
  expect(resolveModelSelection(modelGroups, stored)).toBeUndefined();
  expect(modelSelectionLabel(modelGroups, stored)).toBe('gone');
});

test('building a selection from an option carries the upstream identity', () => {
  expect(modelSelectionFromOption(modelGroups[0].models[1])).toEqual({
    modelEntityId: 'provider-one',
    modelName: 'smart',
    modelUpstreamName: 'provider-model-b',
  });
});

test('creation preferences fall back to the instance default when the stored model is unavailable', () => {
  expect(resolveAiSessionCreationModelSelection(modelGroups, {
    modelSelection: { modelEntityId: 'provider-one', modelName: 'old-smart', modelUpstreamName: 'provider-model-b' },
  })).toEqual({ modelEntityId: 'provider-one', modelName: 'smart', modelUpstreamName: 'provider-model-b' });
  expect(resolveAiSessionCreationModelSelection(modelGroups, {
    modelSelection: { modelEntityId: 'provider-one', modelName: 'gone', modelUpstreamName: 'provider-model-gone' },
  })).toEqual({ modelEntityId: 'provider-one', modelName: 'fast', modelUpstreamName: 'provider-model-a' });
  expect(resolveAiSessionCreationModelSelection(modelGroups, {})).toEqual({
    modelEntityId: 'provider-one',
    modelName: 'fast',
    modelUpstreamName: 'provider-model-a',
  });
});

test('built-in selections stay distinct from entity models with the same name', () => {
  const builtIn = {
    builtinProvider: 'openai' as const,
    modelName: 'fast',
    modelUpstreamName: 'provider-model-a',
  };
  expect(sameModelSelection(builtIn, modelGroups[0].models[0])).toBe(false);
  expect(sameModelSelection(builtIn, { ...builtIn, modelName: 'renamed-fast' })).toBe(true);
  expect(findModelOption(modelGroups, builtIn)).toBeUndefined();
  expect(resolveModelSelection(modelGroups, builtIn)).toBeUndefined();
  expect(modelSelectionLabel(modelGroups, builtIn)).toBe('fast');
});

test('creation preferences preserve a built-in selection instead of switching sources', () => {
  const builtIn = {
    builtinProvider: 'openai' as const,
    modelName: 'GPT-5',
    modelUpstreamName: 'gpt-5',
  };
  expect(resolveAiSessionCreationModelSelection(modelGroups, { modelSelection: builtIn })).toEqual(builtIn);
  expect(resolveAiSessionCreationModelSelection(modelGroups, { modelSelection: builtIn }, false)).toEqual(modelSelectionFromOption(modelGroups[0].models[0]));
  const option = { ...builtIn, modelName: 'Updated label', providerName: 'user@example.com', isDefault: true };
  const official = { builtinProvider: 'openai' as const, providerName: 'user@example.com', models: [option] };
  const expected = { ...builtIn, modelName: 'Updated label' };
  expect(modelSelectionFromOption(option)).toEqual(expected);
  expect(resolveModelSelection([official, ...modelGroups], builtIn)).toEqual(expected);
  expect(resolveAiSessionCreationModelSelection([official], {}, false)).toEqual(expected);
  expect(resolveAiSessionCreationModelSelection([official, ...modelGroups], {}, false)).toEqual(modelSelectionFromOption(modelGroups[0].models[0]));
});
