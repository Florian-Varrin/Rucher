<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { Chat } from '../chat/store.ts';
import type { Desk } from '../desk/store.ts';
import { treeOf } from '../tree/tree.ts';
import AgentThread from './AgentThread.vue';
import PlanView from './PlanView.vue';
import ReportView from './ReportView.vue';
import type { Modal, ModalView } from './store.ts';
import TriageView from './TriageView.vue';

// The one dialog over the session: what is in it reads, the decision stays in the thread.
const props = defineProps<{ desk: Desk; chat: Chat; modal: Modal }>();
// The element the focus came from is gone.
const emit = defineEmits<{ returned: [] }>();
const view = computed(() => props.modal.state.view);
const session = computed(() =>
  treeOf(props.desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === view.value?.session),
);

const TITLES: Record<ModalView['type'], string> = {
  plan: 'Plan',
  report: 'Report',
  triage: 'Findings',
  thread: 'Agent',
};
const title = computed(() => {
  const shown = view.value;
  if (!shown) return '';
  return shown.type === 'thread'
    ? `Agent ${shown.agent} · read-only`
    : `${TITLES[shown.type]} · ${shown.agent}`;
});

interface Layer {
  keydown?(event: KeyboardEvent): void;
  escape?(): boolean;
  focus(): void;
}

const dialog = ref<HTMLDialogElement | null>(null);
const layer = ref<Layer | null>(null);
let opener: HTMLElement | null = null;

// Its content mounts before the dialog opens, and opening it focuses its first button.
function enter(): void {
  const element = dialog.value;
  if (!element) return;
  if (!element.open) element.showModal();
  layer.value?.focus();
}

// A focused control that goes would leave the next keys outside the dialog.
function left(event: FocusEvent): void {
  // Between two controls nothing is focused yet: taking the focus here would break Tab.
  if (dialog.value?.contains(event.relatedTarget as Node | null)) return;
  void nextTick(() => {
    if (dialog.value && !dialog.value.contains(document.activeElement)) layer.value?.focus();
  });
}

const shown = computed(() => {
  const current = view.value;
  return current && session.value ? `${current.type}/${current.session}/${current.agent}` : null;
});
watch(shown, enter, { flush: 'post' });

watch(
  view,
  (current, before) => {
    if (current && !before) opener = document.activeElement as HTMLElement | null;
    if (current || !before) return;
    void nextTick(() => {
      if (opener?.isConnected && opener !== document.body) opener.focus();
      // Hidden or gone meanwhile: the app says where the keys go.
      if (document.activeElement !== opener || opener === document.body) emit('returned');
      opener = null;
    });
  },
  { flush: 'sync' },
);
onMounted(enter);

function close(): void {
  props.modal.close();
}

function switchTo(type: ModalView['type']): void {
  if (view.value) props.modal.open({ ...view.value, type });
}

function keydown(event: KeyboardEvent): void {
  // The browser's own save and open.
  if ((event.ctrlKey || event.metaKey) && ['s', 'o'].includes(event.key.toLowerCase())) {
    event.preventDefault();
  }
  if (event.key !== 'Escape') {
    layer.value?.keydown?.(event);
    return;
  }
  // A field that keeps its Esc, leaving a vim mode, marks it.
  if (event.defaultPrevented || event.isComposing) return;
  event.preventDefault();
  if (event.repeat) return;
  if (!layer.value?.escape?.()) close();
  else void nextTick(() => layer.value?.focus());
}
</script>

<template>
  <dialog
    v-if="view"
    ref="dialog"
    class="modal"
    :class="view.type"
    :aria-label="title"
    data-testid="modal"
    @keydown="keydown"
    @cancel.prevent
    @close="close"
    @focusout="left"
  >
    <header>
      <h2 data-testid="modal-title">{{ title }}</h2>
      <button type="button" data-testid="modal-close" @click="close">Close</button>
    </header>
    <template v-if="session" :key="shown ?? ''">
      <PlanView
        v-if="view.type === 'plan'"
        ref="layer"
        :desk="desk"
        :modal="modal"
        :session="view.session"
        :agent="view.agent"
        :served="session.served === true"
      />
      <ReportView
        v-else-if="view.type === 'report'"
        ref="layer"
        :desk="desk"
        :session="view.session"
        :agent="view.agent"
        @plan="switchTo('plan')"
      />
      <TriageView
        v-else-if="view.type === 'triage'"
        ref="layer"
        :desk="desk"
        :session="view.session"
        :agent="view.agent"
      />
      <AgentThread
        v-else
        ref="layer"
        :desk="desk"
        :chat="chat"
        :modal="modal"
        :session="session"
        :name="view.agent"
        @plan="switchTo('plan')"
        @report="switchTo('report')"
        @close="close"
      />
    </template>
  </dialog>
</template>

<style scoped>
.modal[open] {
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-sizing: border-box;
  width: min(1000px, 92vw);
  height: 88vh;
  max-height: 88vh;
  padding: 16px 20px;
  border-radius: 14px;
  font-size: var(--fs-xl);
}
.modal.thread {
  background: var(--panel-3);
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
header button {
  padding: 2px 10px;
}
</style>
