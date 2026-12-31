<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { direction, isTyping, stepOf } from '../shell/commands.ts';
import type { Chat } from '../chat/store.ts';
import type { Desk } from '../desk/store.ts';
import { treeOf } from '../tree/tree.ts';
import { clickOutside } from '../ui/outside.ts';
import AgentThread from './AgentThread.vue';
import JobGraph from './JobGraph.vue';
import PlanView from './PlanView.vue';
import ReportView from './ReportView.vue';
import type { Modal, ModalView } from './store.ts';
import TriageView from './TriageView.vue';

// The one dialog over the session: what is in it reads, the decision stays in the thread.
const props = defineProps<{ desk: Desk; chat: Chat; modal: Modal }>();
// The element the focus came from is gone.
const emit = defineEmits<{ returned: []; item: [id: string] }>();
const view = computed(() => props.modal.state.view);
const session = computed(() =>
  treeOf(props.desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === view.value?.session),
);

const TITLES: Record<ModalView['type'], string> = {
  plan: 'plan',
  job: 'job',
  report: 'report',
  triage: 'findings',
  thread: 'read-only',
};

// What a layer adds to the window's head.
interface Head {
  version?: number | undefined;
  editing?: boolean;
  unsaved?: boolean;
  vim?: string | undefined;
  hint?: string;
  // Almost as large as the app.
  wide?: boolean;
}

interface Layer {
  head?: Head;
  keydown?(event: KeyboardEvent): void;
  escape?(): boolean;
  focus(): void;
}

const dialog = ref<HTMLDialogElement | null>(null);
const layer = ref<Layer | null>(null);
let opener: HTMLElement | null = null;

const head = computed<Head>(() => layer.value?.head ?? {});
const title = computed(() => {
  const shown = view.value;
  if (!shown) return '';
  if (shown.type === 'job') {
    const job = session.value?.view?.jobs.find((one) => one.id === shown.job);
    return `${job?.title ?? `Job ${shown.job}`} · job`;
  }
  const name = shown.type === 'thread' ? `Agent ${shown.agent}` : shown.agent;
  const { version, editing } = head.value;
  const more = `${version ? ` · version ${version}` : ''}${editing ? ' · editing' : ''}`;
  return `${name} · ${TITLES[shown.type]}${more}`;
});

function openItem(id: string): void {
  close();
  emit('item', id);
}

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
  return current && session.value
    ? `${current.type}/${current.session}/${current.job ?? current.agent}`
    : null;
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

// For what was over the window and had nothing to give the focus back to.
defineExpose({ focus: () => layer.value?.focus() });

function switchTo(type: ModalView['type']): void {
  if (view.value) props.modal.open({ ...view.value, type });
}

function openAgent(name: string, step: string | null): void {
  const current = view.value;
  if (!current) return;
  const back = { type: current.type, agent: current.agent, job: current.job, step };
  props.modal.open({ type: 'thread', session: current.session, agent: name, back });
}

const back = computed(() => (view.value?.type === 'thread' ? view.value.back : undefined));

// The arrows scroll a reading by themselves.
function scrollKey(event: KeyboardEvent): void {
  const way = event.key.length === 1 ? direction(event) : null;
  if ((way !== 'up' && way !== 'down') || event.defaultPrevented || isTyping(event.target)) return;
  let box = event.target as HTMLElement | null;
  while (box && !scrolls(box)) box = box.parentElement;
  if (!box) return;
  event.preventDefault();
  box.scrollBy({ top: stepOf(way) * 40 });
}

const scrolls = (box: HTMLElement): boolean =>
  box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY);

function keydown(event: KeyboardEvent): void {
  // The browser's own save and open.
  if ((event.ctrlKey || event.metaKey) && ['s', 'o'].includes(event.key.toLowerCase())) {
    event.preventDefault();
  }
  if (event.key !== 'Escape') {
    layer.value?.keydown?.(event);
    scrollKey(event);
    return;
  }
  // A field that keeps its Esc, leaving a vim mode, marks it.
  if (event.defaultPrevented || event.isComposing) return;
  event.preventDefault();
  if (!event.repeat) escape();
}

function escape(): void {
  if (layer.value?.escape?.()) void nextTick(() => layer.value?.focus());
  else if (back.value) props.modal.open({ session: view.value!.session, ...back.value });
  else close();
}

const outside = clickOutside(escape);
</script>

<template>
  <dialog
    v-if="view"
    ref="dialog"
    class="modal"
    :class="[view.type, { editing: head.editing, wide: head.wide }]"
    :aria-label="title"
    data-testid="modal"
    @keydown="keydown"
    @cancel.prevent
    @close="close"
    @focusout="left"
    @mousedown="outside.press"
    @mouseup="outside.release"
  >
    <header>
      <h2 data-testid="modal-title">
        {{ title }}<span v-if="head.vim" data-testid="plan-vim-mode"> · {{ head.vim }}</span>
      </h2>
      <p class="hint">
        {{ head.hint }}
        <button type="button" data-testid="modal-close" @click="back ? escape() : close()">
          <template v-if="back">Esc to the graph</template>
          <template v-else>{{
            head.editing ? (head.unsaved ? 'Close and keep' : 'Close') : 'Esc to close'
          }}</template>
        </button>
      </p>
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
        :step="view.step"
        @agent="openAgent"
      />
      <JobGraph
        v-else-if="view.type === 'job'"
        ref="layer"
        :desk="desk"
        :session="view.session"
        :job="view.job!"
        :step="view.step"
        @agent="openAgent"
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
        @item="openItem"
        @close="close"
      />
    </template>
  </dialog>
</template>

<style scoped>
.modal[open] {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: min(760px, 100vw - 80px);
  max-height: calc(100vh - 80px);
  padding: 0;
  overflow: hidden;
  border-radius: 16px;
  font-size: 17px;
}
.modal.wide[open] {
  width: calc(100vw - 56px);
  max-width: none;
  height: calc(100vh - 48px);
  max-height: none;
}
.modal::backdrop {
  background: rgb(8 9 11 / 0.62);
}
.modal.editing {
  background: var(--bg);
  border-color: #8a6420;
}
.modal.thread {
  --fg-2: #c9dbf0;
  --muted: #a9c0dc;
  --border: #34506e;
  --border-strong: #3d648d;
  --field: #14263a;
  --bubble: #1f3b59;
  --card: #1f3b59;
  --danger: #fca5a5;
  background: #14263a;
  border-color: #3d648d;
}
header {
  display: flex;
  flex: none;
  justify-content: space-between;
  align-items: baseline;
  gap: 16px;
  padding: 16px 24px;
  background: var(--selected);
  font-size: var(--fs-xl);
}
.thread header {
  background: #1f3b59;
}
h2 {
  margin: 0;
  font-size: inherit;
  font-weight: 500;
}
.hint {
  margin: 0;
  color: var(--fg-2);
  white-space: nowrap;
}
.hint button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
}
.hint button:hover {
  color: var(--fg-strong);
}
.hint button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
@media (max-height: 700px) {
  .modal.wide[open] {
    height: calc(100vh - 16px);
  }
  .wide header {
    padding-block: 8px;
  }
}
</style>
