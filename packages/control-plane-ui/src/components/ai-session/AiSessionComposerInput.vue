<script setup lang="ts">
import { watch } from "vue";
import { Node } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { UndoRedo } from "@tiptap/extensions";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditor, VueNodeViewRenderer } from "@tiptap/vue-3";
import AiSessionComposerMention from "./AiSessionComposerMention.vue";
import { composerDraft, composerFragment, composerPosition } from "./composerDocument";
import type { AiSessionMentionBinding } from "./mentions";

const props = defineProps<{
  value: string;
  bindings: AiSessionMentionBinding[];
  disabled?: boolean;
  placeholder: string;
  describedBy?: string;
}>();

const emit = defineEmits<{
  edit: [draft: ReturnType<typeof composerDraft>];
  cursor: [draft: ReturnType<typeof composerDraft>];
  keydown: [event: KeyboardEvent];
  paste: [event: ClipboardEvent];
  ready: [];
}>();

const Mention = Node.create({
  name: "aiSessionMention",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    id: { default: null, rendered: false },
    token: { default: "", rendered: false },
    reference: { default: null, rendered: false },
    preview: { default: null, rendered: false },
  }),
  renderHTML: ({ node }) => ["span", {}, node.attrs.token],
  renderText: ({ node }) => node.attrs.token,
  addNodeView: () => VueNodeViewRenderer(AiSessionComposerMention),
});

function currentDraft(state: EditorState) {
  return composerDraft(state.doc, state.selection.empty ? state.selection.from : undefined);
}

function syncDraft() {
  const current = editor.value;
  if (!current) return;
  const { schema, plugins } = current.state;
  const content = composerFragment(schema, props.value, props.bindings);
  if (!current.state.doc.firstChild?.content.eq(content)) {
    const doc = schema.topNodeType.create(null, schema.nodes.paragraph!.create(null, content));
    current.view.updateState(EditorState.create({ schema, plugins, doc, selection: TextSelection.atEnd(doc) }));
  }
}

function syncAttributes() {
  const current = editor.value;
  if (!current) return;
  current.setOptions({ editorProps: {
    ...current.options.editorProps,
    attributes: {
      class: "ai-session-composer__input",
      role: "textbox",
      "aria-label": props.placeholder,
      "aria-multiline": "true",
      "aria-disabled": String(Boolean(props.disabled)),
      ...(props.describedBy ? { "aria-describedby": props.describedBy } : {}),
    },
  }, editable: !props.disabled });
}

const editor = useEditor({
  editable: !props.disabled,
  injectCSS: false,
  extensions: [Document.extend({ content: "paragraph" }), Paragraph, Text, HardBreak.extend({
    addKeyboardShortcuts() {
      return { ...this.parent?.(), Enter: () => this.editor.commands.setHardBreak() };
    },
  }), UndoRedo, Mention],
  editorProps: {
    handleKeyDown(view, event) {
      if (view.composing || event.isComposing) return false;
      emit("keydown", event);
      return event.defaultPrevented;
    },
    handleDOMEvents: {
      keydown(_view, event) {
        return event.isComposing;
      },
      paste(view, event) {
        emit("paste", event);
        if (!event.defaultPrevented && event.clipboardData) {
          event.preventDefault();
          const text = event.clipboardData.getData("text/plain");
          if (text && view.editable) {
            const fragment = composerFragment(view.state.schema, text);
            const { from, to } = view.state.selection;
            view.dispatch(closeHistory(view.state.tr.replaceWith(from, to, fragment)).scrollIntoView());
          }
        }
        return event.defaultPrevented;
      },
    },
  },
  onTransaction({ editor: current, transaction }) {
    if (!transaction.docChanged && !transaction.selectionSet) return;
    const draft = currentDraft(current.state);
    if (transaction.docChanged) emit("edit", draft);
    if (!current.view.composing) emit("cursor", draft);
  },
  onCreate() {
    syncDraft();
    syncAttributes();
    emit("ready");
  },
});

watch(() => [props.value, props.bindings], syncDraft);
watch(() => [!props.value, props.disabled, props.placeholder, props.describedBy], syncAttributes);

function replaceRange(start: number, end: number, value: string, bindings: AiSessionMentionBinding[] = [], focus = true) {
  const current = editor.value;
  if (!current) return;
  const { state, view } = current;
  const from = composerPosition(state.doc, start);
  const to = composerPosition(state.doc, end);
  if (from === undefined || to === undefined) return;
  const fragment = composerFragment(state.schema, value, bindings);
  const transaction = closeHistory(state.tr.replaceWith(from, to, fragment));
  transaction.setSelection(TextSelection.create(transaction.doc, from + fragment.size));
  view.dispatch(transaction.scrollIntoView());
  if (focus) view.focus();
  return true;
}

function editableSelection() {
  const current = editor.value;
  if (!current || !current.view.editable || current.view.composing || !current.view.dom.isConnected) return;
  const { doc, selection } = current.state;
  const draft = composerDraft(doc, selection.from);
  const start = draft.cursor!;
  const end = selection.empty ? start : composerDraft(doc, selection.to).cursor!;
  return { ...draft, start, end };
}

function read() {
  return editor.value ? currentDraft(editor.value.state) : undefined;
}

function refreshCursor() {
  const current = editor.value;
  if (current && !current.view.composing) emit("cursor", currentDraft(current.state));
}

defineExpose({ element: () => editor.value?.view.dom, focus: () => editor.value?.view.focus(), read, replaceRange, editableSelection });
</script>

<template>
  <div class="ai-session-composer-input">
    <Transition name="ai-session-composer-input__placeholder" mode="out-in">
      <span
        v-if="!value"
        :key="placeholder"
        class="ai-session-composer-input__placeholder"
        aria-hidden="true"
      >{{ placeholder }}</span>
    </Transition>
    <EditorContent
      :editor="editor"
      @click="refreshCursor"
      @compositionend="refreshCursor"
    />
  </div>
</template>

<style scoped>
.ai-session-composer-input {
  position: relative;
}

.ai-session-composer-input :deep(.ai-session-composer__input) {
  position: relative;
  min-height: calc(
    var(--ai-composer-min-rows, 2) * var(--ai-composer-input-line-height, 1.45) * var(--ai-composer-input-font-size, 14px)
    + var(--ai-composer-input-chrome, 20px)
  );
  overflow: hidden;
  outline: none;
  color: var(--ai-composer-text, currentColor);
  font-size: var(--ai-composer-input-font-size, 14px);
  line-height: var(--ai-composer-input-line-height, 1.45);
  padding: var(--ai-session-composer-input-padding, 12px var(--ai-composer-input-padding-right, 18px) 8px 18px);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-session-composer-input :deep(.tiptap p) { margin: 0; }
.ai-session-composer-input :deep(img.ProseMirror-separator) {
  display: inline !important;
  border: none !important;
  margin: 0 !important;
  width: 0 !important;
  height: 0 !important;
}

.ai-session-composer-input__placeholder {
  position: absolute;
  inset: 0;
  overflow: hidden;
  padding: var(--ai-session-composer-input-padding, 12px var(--ai-composer-input-padding-right, 18px) 8px 18px);
  color: hsl(var(--muted-foreground));
  font-size: var(--ai-composer-input-font-size, 14px);
  line-height: var(--ai-composer-input-line-height, 1.45);
  overflow-wrap: anywhere;
  pointer-events: none;
  user-select: none;
  white-space: pre-wrap;
}

.ai-session-composer-input__placeholder-enter-active,
.ai-session-composer-input__placeholder-leave-active {
  transition: opacity 140ms ease;
}

.ai-session-composer-input__placeholder-enter-from,
.ai-session-composer-input__placeholder-leave-to {
  opacity: 0;
}
</style>
