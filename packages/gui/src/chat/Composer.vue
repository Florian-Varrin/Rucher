<script setup lang="ts">
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  type CompletionContext,
  type CompletionResult,
  completionStatus,
  moveCompletionSelection,
  selectedCompletion,
  startCompletion,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, insertNewline } from '@codemirror/commands';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderText } from '@codemirror/view';
import { getCM, Vim, vim } from '@replit/codemirror-vim';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { baseExtensions, leaveOnTab } from '../ui/codemirror.ts';
import { asTyped, type Suggested } from './complete.ts';
import { createImageMarks } from './image-editor.ts';
import type { PendingImage } from './images.ts';
import { vimStore } from '../ui/vim.ts';
import { type ComposerAction, escapeAction, type VimMode, withoutAltArrows } from './composer.ts';

const props = defineProps<{
  modelValue: string;
  // Those of the text, in the order of its marks.
  images: PendingImage[];
  // The number of the first mark of the text, and the one the field numbers from.
  first?: number;
  next?: number;
  vim: boolean;
  placeholder: string;
  label: string;
  // Whose text this is: another one starts its own undo history.
  conversation?: string | undefined;
  suggest?: ((text: string) => Promise<Suggested | null>) | undefined;
  // What a key does besides editing: the action is run by the time it returns.
  claim: (event: KeyboardEvent, vim: VimMode | null) => ComposerAction | null;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: string];
  'update:images': [value: PendingImage[]];
  'update:first': [value: number];
}>();

const host = ref<HTMLElement | null>(null);
const marks = createImageMarks();
let view: EditorView | null = null;
const vimSlot = new Compartment();
const attributes = new Compartment();
const hint = new Compartment();
const past = new Compartment();

function vimState() {
  const cm = view && getCM(view);
  return cm?.state.vim ?? null;
}

function modeOf(): VimMode {
  const state = vimState();
  if (!state) return 'insert';
  if (state.insertMode) return 'insert';
  return state.visualMode ? 'visual' : 'normal';
}

// The composer is a chat box: it opens in insert mode, whatever vim's own default.
function enterInsert(): void {
  const cm = view && getCM(view);
  if (cm && !cm.state.vim?.insertMode) Vim.handleKey(cm as never, 'i', 'user');
}

function watchMode(): void {
  const cm = view && getCM(view);
  cm?.on('vim-mode-change', (event: { mode: VimMode }) => report(event.mode));
  report();
}

function report(mode: VimMode = modeOf()): void {
  if (host.value?.contains(document.activeElement)) vimStore.report(host.value, mode);
}

function left(event: FocusEvent): void {
  if (host.value && !host.value.contains(event.relatedTarget as Node | null)) {
    vimStore.report(host.value, null);
  }
}

// A vim command half typed takes the next key.
function vimPending(): boolean {
  const state = props.vim ? vimState() : null;
  return state
    ? state.inputState.keyBuffer.length > 0 || Boolean(state.inputState.operator)
    : false;
}

async function source(context: CompletionContext): Promise<CompletionResult | null> {
  if (props.vim && modeOf() !== 'insert') return null;
  // One character for each mark, so the positions found stay those of the editor; not a space, so
  // no row replaces a mark as if it were between two words.
  const typed = context.state.sliceDoc(0, context.pos).replace(/[\uf600-\uf6ff]/g, '\ufffc');
  const found = await props.suggest?.(typed).catch(() => null);
  if (!found || context.aborted) return null;
  if (found.complete && found.rows.length === 1) return null;
  const groups = [...new Set(found.rows.map((row) => row.group))];
  return {
    from: found.from,
    filter: false,
    options: found.rows.map((row) => ({
      label: row.label,
      detail: row.detail,
      apply: row.insert,
      typed: asTyped(row, found.from, typed),
      ...(row.group ? { section: { name: row.group, rank: groups.indexOf(row.group) } } : {}),
    })),
  };
}

const popup = autocompletion({
  override: [source],
  activateOnTypingDelay: 0,
  activateOnCompletion: () => true,
  interactionDelay: 0,
  defaultKeymap: false,
  icons: false,
  aboveCursor: true,
});

// Whether the open popup took the key; closed, every key is the editor's or the app's.
function popupKey(event: KeyboardEvent, editor: EditorView): boolean {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return false;
  }
  if (completionStatus(editor.state) !== 'active') return false;
  switch (event.key) {
    case 'ArrowDown':
      return moveCompletionSelection(true)(editor);
    case 'ArrowUp':
      return moveCompletionSelection(false)(editor);
    case 'Escape':
      return closeCompletion(editor);
    case 'Enter':
      // A held key takes no row: the next one may run an action.
      if (event.repeat) return true;
      // Nothing left to write: the key sends.
      if ((selectedCompletion(editor.state) as { typed?: boolean } | null)?.typed) return false;
      return acceptCompletion(editor);
    case 'Tab':
      return acceptCompletion(editor);
    default:
      return false;
  }
}

// Vim's command line has an input of its own, outside the text.
function claimed(event: KeyboardEvent, editor: EditorView): boolean {
  if (!editor.contentDOM.contains(event.target as Node) || vimPending()) return false;
  const action = props.claim(event, props.vim ? modeOf() : null);
  if (action === 'newline') insertNewline(editor);
  return action !== null && action !== 'type';
}

// Ctrl+X over a selection is the browser's cut, before vim reads the key.
function cuts(event: KeyboardEvent, editor: EditorView): boolean {
  if (event.key !== 'x' || !event.ctrlKey || event.altKey || event.metaKey) return false;
  if (!editor.contentDOM.contains(event.target as Node)) return false;
  return editor.state.selection.ranges.some((range) => !range.empty);
}

function capture(event: KeyboardEvent): void {
  if (view && cuts(event, view)) event.stopPropagation();
  else if (view && (popupKey(event, view) || claimed(event, view))) {
    event.preventDefault();
    event.stopPropagation();
  } else leaveOnTab(event);
}

const escape = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event, editor) {
      if (event.key !== 'Escape' || event.isComposing) return false;
      const action = escapeAction(
        props.vim && vimState() ? { mode: modeOf(), pending: vimPending() } : null,
      );
      if (action === 'vim') return false;
      event.preventDefault();
      editor.contentDOM.blur();
      return true;
    },
    // A dropped file is a reference (the form's drop), not text to insert.
    drop: (event) => Boolean(event.dataTransfer?.types.includes('Files')),
    focus: () => {
      if (props.vim) enterInsert();
      return false;
    },
  }),
);

// Every change goes out: the props only catch up at the next render, so comparing with them would
// drop a change that one key takes back.
function publish(): void {
  if (!view) return;
  const first = marks.first(view.state);
  const { text, images } = marks.read(view.state.doc, first);
  emit('update:first', first);
  emit('update:images', images);
  emit('update:modelValue', text);
}

function shows(text: string, images: readonly PendingImage[]): boolean {
  const shown = marks.read(view!.state.doc, props.first ?? 1);
  return (
    shown.text === text &&
    shown.images.length === images.length &&
    shown.images.every((image, index) => image.id === images[index]!.id)
  );
}

function contentAttributes() {
  return EditorView.contentAttributes.of({
    'aria-label': props.label,
    'aria-multiline': 'true',
    'data-testid': 'composer',
  });
}

const written = () => ({
  text: props.modelValue,
  images: props.images,
  first: props.first ?? 1,
});

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: marks.write(written()),
      extensions: [
        escape,
        vimSlot.of(props.vim ? vim() : []),
        popup,
        past.of(history()),
        keymap.of([...withoutAltArrows(defaultKeymap), ...historyKeymap]),
        ...baseExtensions,
        marks.extension,
        hint.of(placeholderText(props.placeholder)),
        attributes.of(contentAttributes()),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) publish();
        }),
      ],
    }),
  });
  marks.number(view, props.next ?? 1);
  publish();
  if (props.vim) {
    enterInsert();
    watchMode();
  }
});

onBeforeUnmount(() => {
  if (host.value) vimStore.report(host.value, null);
  view?.destroy();
  view = null;
});

watch(
  () =>
    [
      props.modelValue,
      props.images.map((image) => image.id).join(),
      props.conversation,
      props.first ?? 1,
      props.next ?? 1,
    ] as const,
  ([value, , conversation, first, next], [, , before]) => {
    if (!view) return;
    marks.number(view, next);
    if (!shows(value, props.images)) {
      const doc = marks.write(written());
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: doc },
        // A text brought back is written on from its end.
        selection: { anchor: doc.length },
      });
    } else if (first !== next) publish();
    if (conversation === before) return;
    view.dispatch({ effects: past.reconfigure([]) });
    view.dispatch({ effects: past.reconfigure(history()) });
  },
  // The editor reads the selection, which lays the page out: once, when the page is all patched.
  { flush: 'post' },
);
watch(
  () => props.vim,
  (on) => {
    view?.dispatch({ effects: vimSlot.reconfigure(on ? vim() : []) });
    if (on) {
      enterInsert();
      watchMode();
    }
  },
);
watch(
  () => props.label,
  () => view?.dispatch({ effects: attributes.reconfigure(contentAttributes()) }),
);
watch(
  () => props.placeholder,
  (text) => view?.dispatch({ effects: hint.reconfigure(placeholderText(text)) }),
);

defineExpose({
  focus: () => view?.focus(),
  complete: () => {
    if (view) startCompletion(view);
  },
  insertImage: (image: PendingImage) => {
    if (view) marks.insert(view, image);
  },
  insertMode: () => {
    if (props.vim) enterInsert();
  },
});
</script>

<template>
  <div ref="host" class="editor" @keydown.capture="capture" @focusin="report()" @focusout="left" />
</template>

<style scoped>
.editor {
  font-size: 17px;
}
.editor :deep(.cm-content) {
  min-height: 1.5em;
  padding: 16px 18px;
  caret-color: var(--fg);
}
.editor :deep(.cm-cursor) {
  border-left-color: var(--fg);
}
.editor :deep(.cm-image-mark) {
  padding: 0 4px;
  border-radius: 5px;
  background: var(--selected);
  color: var(--fg-2);
  white-space: nowrap;
}
/* Vim's block cursor repeats the character under it, which has no glyph. */
.editor :deep(.cm-on-mark .cm-fat-cursor) {
  color: transparent !important;
}
.editor :deep(.cm-tooltip:has(.cm-image-preview)) {
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--panel-2);
  padding: 4px;
}
.editor :deep(.cm-image-preview img) {
  display: block;
  max-width: 240px;
  max-height: 180px;
  border-radius: 5px;
}
</style>
