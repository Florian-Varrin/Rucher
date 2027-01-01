<script setup lang="ts">
import { defaultKeymap, history, historyKeymap, insertNewline } from '@codemirror/commands';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderText } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { escapeAction, type VimMode, withoutAltArrows } from '../chat/composer.ts';
import { baseExtensions, escGuard, leaveOnTab, vimExtension } from './codemirror.ts';
import { vimStore } from './vim.ts';

const props = defineProps<{
  modelValue: string;
  label: string;
  placeholder?: string;
  testid?: string;
  rows?: number;
  enterSubmits?: boolean;
  // Ctrl+Enter does nothing.
  enterOnly?: boolean;
  // Never vim: a single Esc belongs to what holds the field.
  plain?: boolean;
  cursorAtEnd?: boolean;
  readonly?: boolean;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: string];
  submit: [];
}>();

const host = ref<HTMLElement | null>(null);
let view: EditorView | null = null;
const vimSlot = new Compartment();
const hint = new Compartment();
const lock = new Compartment();

function vimState() {
  const cm = view && getCM(view);
  return cm?.state.vim ?? null;
}

function modeOf(): VimMode {
  const state = vimState();
  if (!state || state.insertMode) return 'insert';
  return state.visualMode ? 'visual' : 'normal';
}

function report(mode: VimMode = modeOf()): void {
  if (props.plain) return;
  if (host.value?.contains(document.activeElement)) vimStore.report(host.value, mode);
}

function left(event: FocusEvent): void {
  if (host.value && !host.value.contains(event.relatedTarget as Node | null)) {
    vimStore.report(host.value, null);
  }
}

function watchMode(): void {
  const cm = view && getCM(view);
  cm?.on('vim-mode-change', (event: { mode: VimMode }) => report(event.mode));
  report();
}

const esc = escGuard();

// A dialog's field opens in insert mode, whatever vim's own default.
function enterInsert(): void {
  const cm = view && getCM(view);
  if (cm && !cm.state.vim?.insertMode) Vim.handleKey(cm as never, 'i', 'user');
}

// Esc leaves vim insert or visual mode or a pending command without closing the dialog around the
// field. In vim normal mode it propagates, so the host closes, as it does without vim.
const escape = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event) {
      esc.arm(event, false);
      if (event.key !== 'Escape' || event.isComposing) return false;
      const state = vimStore.on ? vimState() : null;
      const pending = state
        ? state.inputState.keyBuffer.length > 0 || Boolean(state.inputState.operator)
        : false;
      const action = escapeAction(state ? { mode: modeOf(), pending } : null);
      esc.arm(event, action === 'vim');
      return false;
    },
    focus: () => {
      if (vimStore.on) enterInsert();
      return false;
    },
  }),
);

function attributes() {
  return EditorView.contentAttributes.of({
    'aria-label': props.label,
    'aria-multiline': 'true',
    ...(props.testid ? { 'data-testid': props.testid } : {}),
  });
}

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      ...(props.cursorAtEnd ? { selection: { anchor: props.modelValue.length } } : {}),
      extensions: [
        escape,
        vimSlot.of(vimExtension(vimStore.on && !props.plain)),
        Prec.high(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                if (!props.enterOnly) emit('submit');
                return true;
              },
            },
            ...(props.enterSubmits
              ? [
                  {
                    key: 'Enter',
                    run: () => {
                      emit('submit');
                      return true;
                    },
                  },
                  { key: 'Shift-Enter', run: insertNewline },
                ]
              : []),
          ]),
        ),
        history(),
        keymap.of([...withoutAltArrows(defaultKeymap), ...historyKeymap]),
        ...baseExtensions,
        EditorView.theme({
          '.cm-content': { minHeight: `${(props.rows ?? 2) * 1.5}em` },
          '&': {
            border: '1px solid var(--border)',
            borderRadius: '6px',
            background: 'var(--field)',
          },
          '&.cm-focused': { outline: '1px solid var(--focus)' },
        }),
        hint.of(placeholderText(props.placeholder ?? '')),
        lock.of([
          EditorView.editable.of(!props.readonly),
          EditorState.readOnly.of(props.readonly === true),
        ]),
        attributes(),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit('update:modelValue', update.state.doc.toString());
        }),
      ],
    }),
  });
});

onMounted(() => {
  if (!vimStore.on || props.plain) return;
  enterInsert();
  watchMode();
});

onBeforeUnmount(() => {
  if (host.value) vimStore.report(host.value, null);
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
  () => vimStore.on,
  (on) => {
    view?.dispatch({ effects: vimSlot.reconfigure(vimExtension(on && !props.plain)) });
    if (!on || props.plain) return;
    enterInsert();
    watchMode();
  },
);
watch(
  () => props.placeholder,
  (text) => view?.dispatch({ effects: hint.reconfigure(placeholderText(text ?? '')) }),
);
watch(
  () => props.readonly,
  (readonly) => {
    view?.dispatch({
      effects: lock.reconfigure([
        EditorView.editable.of(!readonly),
        EditorState.readOnly.of(readonly === true),
      ]),
    });
  },
);

defineExpose({ focus: () => view?.focus() });
</script>

<template>
  <div
    ref="host"
    class="text-editor"
    @keydown.capture="leaveOnTab"
    @keydown="esc.settle"
    @focusin="report()"
    @focusout="left"
  />
</template>
