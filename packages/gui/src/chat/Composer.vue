<script setup lang="ts">
import { history, historyKeymap, defaultKeymap, insertNewline } from '@codemirror/commands';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  keymap,
  placeholder as placeholderText,
} from '@codemirror/view';
import { getCM, Vim, vim } from '@replit/codemirror-vim';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { escapeAction, type VimMode, withoutAltArrows } from './composer.ts';

const props = defineProps<{
  modelValue: string;
  vim: boolean;
  disabled: boolean;
  placeholder: string;
  label: string;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: string];
  send: [];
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

const escape = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event, editor) {
      if (event.key !== 'Escape' || event.isComposing) return false;
      const state = props.vim ? vimState() : null;
      const pending = state
        ? state.inputState.keyBuffer.length > 0 || Boolean(state.inputState.operator)
        : false;
      const action = escapeAction(state ? { mode: modeOf(), pending } : null);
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

const theme = EditorView.theme({
  '&': { color: 'inherit', backgroundColor: 'transparent', fontSize: 'inherit' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.5', maxHeight: '40vh', overflow: 'auto' },
  '.cm-content': {
    padding: '8px 10px 2px',
    minHeight: '3em',
    caretColor: 'var(--accent, #f59e0b)',
  },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--muted-2, #85857f)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent, #f59e0b)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
    {
      background: 'rgb(245 158 11 / 0.3)',
    },
  '.cm-fat-cursor': {
    background: 'var(--accent, #f59e0b) !important',
    color: '#1a1204 !important',
  },
  '&:not(.cm-focused) .cm-fat-cursor': {
    background: 'none !important',
    outline: '1px solid var(--accent, #f59e0b)',
  },
  '.cm-vim-panel': { padding: '0 10px', fontFamily: 'var(--mono)', fontSize: 'var(--fs-s, 11px)' },
  '.cm-vim-panel input': { background: 'none', border: 'none', outline: 'none' },
});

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
        Prec.high(
          keymap.of([
            {
              key: 'Enter',
              run: () => {
                emit('send');
                return true;
              },
            },
            { key: 'Shift-Enter', run: insertNewline },
          ]),
        ),
        history(),
        keymap.of([...withoutAltArrows(defaultKeymap), ...historyKeymap]),
        drawSelection(),
        EditorState.allowMultipleSelections.of(true),
        EditorView.lineWrapping,
        theme,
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
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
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

// Tab moves focus out of the field in every vim mode: the editor never sees it.
function leaveOnTab(event: KeyboardEvent): void {
  if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.stopPropagation();
  }
}

defineExpose({
  focus: () => view?.focus(),
  insertMode: () => {
    if (props.vim) enterInsert();
  },
});
</script>

<template>
  <div ref="host" class="editor" @keydown.capture="leaveOnTab" />
</template>
