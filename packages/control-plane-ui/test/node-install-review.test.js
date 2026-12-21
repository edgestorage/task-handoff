import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import { compileScript, parse } from 'vue/compiler-sfc';
import { settings as chinese } from '../src/i18n/locales/zh-CN/settings.ts';
import { settings as english } from '../src/i18n/locales/en-US/settings.ts';

function component(name, modules) {
  const file = new URL(`../src/apps/control-plane/${name}.vue`, import.meta.url);
  const script = compileScript(parse(readFileSync(file, 'utf8'), { filename: name }).descriptor, { id: name, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('require', 'exports', code)(name => {
    assert.ok(modules[name], name);
    return modules[name];
  }, exports);
  return exports.default;
}

test('review requires explicit selection and exact deployment fingerprint; keyboard, disconnect and revision changes are safe', async context => {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true, url: 'https://control.test' });
  for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'NodeFilter', 'Element', 'HTMLElement', 'SVGElement', 'MutationObserver', 'CustomEvent', 'Event', 'MouseEvent', 'KeyboardEvent', 'HTMLInputElement']) globalThis[key] = window[key];
  for (const key of ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) globalThis[key] = window[key].bind(window);
  const vue = await import('vue');
  const reka = await import('reka-ui');
  const language = vue.shallowRef(english.installClaim);
  assert.deepEqual(Object.keys(chinese.installClaim).sort(), Object.keys(english.installClaim).sort());
  const review = component('settings/NodeInstallReview', {
    vue, '@lucide/vue': await import('@lucide/vue'),
    'vue-i18n': { useI18n: () => ({ t: key => language.value[key.split('.').at(-1)] }) },
    '../../../i18n/index': { useControlPlaneLocale: () => ({ locale: 'en-US' }) },
    '../../../i18n/presentation': { formatDateTime: date => date.toISOString() },
    '../../../components/ui/button': { Button: 'button' },
    '../../../components/ui/toggle-group': { ToggleGroup: reka.ToggleGroupRoot, ToggleGroupItem: reka.ToggleGroupItem },
    '../shared/ControlPlaneInput.vue': { __esModule: true, default: component('shared/ControlPlaneInput', { vue }) },
  });
  const decisions = [];
  const candidates = ['a', 'b'].map(letter => ({ nodeId: 'node_same', online: true, fingerprint: `sha256:${letter.repeat(43)}` }));
  const props = vue.reactive({ connected: true, busy: false, logs: 'kubectl logs deployment/test',
    snapshot: { status: 'pending', installId: 'install_one', revision: 3, expiresAt: '2126-01-01T00:00:00.000Z', candidates } });
  const app = vue.createApp(() => vue.h(review, { ...props, onDecide: decision => decisions.push(decision) }));
  app.mount(document.querySelector('main'));
  context.after(() => { app.unmount(); window.close(); });
  const choices = () => [...document.querySelectorAll('.candidate')];
  const action = name => [...document.querySelectorAll('.actions button')].find(button => button.textContent.trim() === language.value[name]);
  const enter = async value => {
    const input = document.querySelector('input');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vue.nextTick();
  };
  await flush();
  assert.equal(action('approve'), undefined);
  assert.equal(document.querySelector('input'), null);
  choices()[0].focus();
  choices()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  await flush();
  assert.equal(document.activeElement, choices()[1]);
  assert.equal(action('approve'), undefined);
  document.activeElement.click();
  await vue.nextTick();
  await enter(candidates[0].fingerprint);
  assert.equal(action('approve').disabled, true);
  assert.equal(document.querySelector('[role="alert"]').textContent, english.installClaim.mismatch);
  await enter(candidates[1].fingerprint);
  action('approve').click();
  assert.deepEqual(decisions, [{ action: 'approve', nodeId: 'node_same', fingerprint: candidates[1].fingerprint, expectedRevision: 3 }]);
  props.snapshot = { ...props.snapshot, revision: 4, candidates: [{ ...candidates[0], online: false }, candidates[1]] };
  language.value = chinese.installClaim;
  await vue.nextTick();
  assert.equal(action('approve'), undefined);
  choices()[0].click();
  await vue.nextTick();
  assert.equal(action('approve').disabled, true);
  action('reject').click();
  assert.deepEqual(decisions[1], { action: 'reject', nodeId: 'node_same', fingerprint: candidates[0].fingerprint, expectedRevision: 4 });
  props.connected = false;
  await vue.nextTick();
  assert.equal(choices().length, 0);
  action('cancel').click();
  assert.deepEqual(decisions[2], { action: 'cancel', expectedRevision: 4 });
});
