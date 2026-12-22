<script setup lang="ts">
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  type CompletionContext,
  type CompletionResult,
  completionStatus,
  moveCompletionSelection,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, insertNewline } from '@codemirror/commands';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderText } from '@codemirror/view';
import { getCM, Vim, vim } from '@replit/codemirror-vim';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { baseExtensions, leaveOnTab } from '../ui/codemirror.ts';
import type { Suggested } from './complete.ts';
import { type ComposerAction, escapeAction, type VimMode, withoutAltArrows } from './composer.ts';

const props = defineProps<{
  modelValue: string;
  vim: boolean;
  disabled: boolean;
  placeholder: string;
  label: string;
  suggest?: ((text: string) => Promise<Suggested | null>) | undefined;
  // What a key does besides editing: the action is run by the time it returns.
  claim: (event: KeyboardEvent, vim: VimMode | null) => ComposerAction | null;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: string];
  mode: [mode: VimMode];
}>();

const host = ref<HTMLElement | null>(null);
let view: EditorView | null = null;
const vimSlot = new Compartment();
const editable = new Compartment();
const attributes = new Compartment();
const hint = new Compartment();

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
  cm?.on('vim-mode-change', (event: { mode: VimMode }) => emit('mode', event.mode));
  emit('mode', modeOf());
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
  const found = await props.suggest?.(context.state.sliceDoc(0, context.pos)).catch(() => null);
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
    case 'Tab':
    case 'Enter':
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

function capture(event: KeyboardEvent): void {
  if (view && (popupKey(event, view) || claimed(event, view))) {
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

function contentAttributes() {
  return EditorView.contentAttributes.of({
    'aria-label': props.label,
    'aria-multiline': 'true',
    'data-testid': 'composer',
  });
}

function editableState() {
  return [EditorView.editable.of(!props.disabled), EditorState.readOnly.of(props.disabled)];
}

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        escape,
        vimSlot.of(props.vim ? vim() : []),
        popup,
        history(),
        keymap.of([...withoutAltArrows(defaultKeymap), ...historyKeymap]),
        ...baseExtensions,
        hint.of(placeholderText(props.placeholder)),
        attributes.of(contentAttributes()),
        editable.of(editableState()),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit('update:modelValue', update.state.doc.toString());
        }),
      ],
    }),
  });
  if (props.vim) {
    enterInsert();
    watchMode();
  }
});

onBeforeUnmount(() => {
  view?.destroy();
  view = null;
});

watch(
  () => props.modelValue,
  (value) => {
    if (!view || value === view.state.doc.toString()) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      // A text brought back is written on from its end.
      selection: { anchor: value.length },
    });
  },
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
  () => props.disabled,
  () => view?.dispatch({ effects: editable.reconfigure(editableState()) }),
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
  insertMode: () => {
    if (props.vim) enterInsert();
  },
});
</script>

<template>
  <div ref="host" class="editor" @keydown.capture="capture" />
</template>
