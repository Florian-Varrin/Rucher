<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { treeOf } from '../tree/tree.ts';
import { clickOutside } from '../ui/outside.ts';
import { worksWords } from './early.ts';
import { jobKey, jobSubject } from './job-done.ts';
import type { Desk } from './store.ts';

const props = defineProps<{ desk: Desk }>();
// `job`: the one whose end was refused, when the focus had nowhere to go back to.
const emit = defineEmits<{ returned: [job: number | undefined] }>();

const state = computed(() => props.desk.state.jobDone);
const open = computed(() => state.value.open);
const key = computed(() => (open.value ? jobKey(open.value) : ''));
const job = computed(() => {
  const target = open.value;
  if (!target) return undefined;
  return treeOf(props.desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((session) => session.id === target.session)
    ?.view?.jobs.find((one) => one.id === target.job);
});
const offer = computed(() => job.value?.can?.done);
const ask = computed(() => {
  const asked = state.value.asks[key.value];
  return asked && asked.stamp === offer.value?.stamp ? asked : undefined;
});
const busy = computed(
  () =>
    (open.value && worksWords(props.desk.state.early[jobSubject(open.value)])) ??
    (offer.value?.underWay ? offer.value.busy : undefined),
);
const summary = computed({
  get: () => state.value.drafts[key.value] ?? '',
  set: (text) => (state.value.drafts[key.value] = text),
});

const dialog = ref<HTMLDialogElement | null>(null);
const field = ref<HTMLTextAreaElement | null>(null);
let opener: HTMLElement | null = null;

function enter(): void {
  if (!dialog.value || dialog.value.open) return;
  dialog.value.showModal();
  field.value?.focus();
}
watch(dialog, enter, { flush: 'post' });
onMounted(enter);

watch(
  () => open.value,
  (current, before) => {
    if (current && !before) opener = document.activeElement as HTMLElement | null;
    if (current || !before) return;
    const refused = state.value.missing[jobKey(before)] !== undefined;
    void nextTick(() => {
      if (opener?.isConnected && opener !== document.body) opener.focus();
      if (document.activeElement !== opener || opener === document.body) {
        emit('returned', refused ? before.job : undefined);
      }
      opener = null;
    });
  },
);

// Ended or gone meanwhile.
watch(
  () => open.value !== null && offer.value === undefined && busy.value === undefined,
  (gone) => gone && props.desk.jobDone.cancel(),
);

// The button the focus was on goes when the question comes or goes: out of the dialog, Esc is lost.
watch(ask, (asked) => {
  void nextTick(() => {
    if (asked || !dialog.value?.contains(document.activeElement)) field.value?.focus();
  });
});

function declare(choice?: { commit: boolean; busy: string }): void {
  if (!open.value || !offer.value || busy.value) return;
  const stamp = choice ? ask.value?.stamp : offer.value.stamp;
  void props.desk.jobDone.declare(open.value, {
    busy: choice?.busy ?? offer.value.busy,
    ...(choice ? { commit: choice.commit } : {}),
    stamp,
  });
}

function keydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) props.desk.jobDone.cancel();
    return;
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !ask.value) {
    event.preventDefault();
    if (!event.repeat) declare();
  }
}

const outside = clickOutside(() => props.desk.jobDone.cancel());
</script>

<template>
  <dialog
    v-if="open && offer"
    ref="dialog"
    class="job-done"
    :aria-label="`Mark ${job!.title} as done`"
    data-testid="job-done-dialog"
    @keydown="keydown"
    @cancel.prevent
    @mousedown="outside.press"
    @mouseup="outside.release"
  >
    <h2>Mark “{{ job!.title }}” as done</h2>
    <p v-if="offer.commits && !ask" data-testid="job-done-commits">{{ offer.commits }}</p>
    <label>
      Summary
      <textarea ref="field" v-model="summary" rows="4" data-testid="job-done-summary"></textarea>
    </label>
    <p class="hint">{{ offer.hint }}</p>
    <div v-if="ask" class="ask" data-testid="job-done-ask">
      <p role="alert">{{ ask.text }}</p>
      <p class="choices">
        <button
          v-for="choice in ask.choices"
          :key="String(choice.commit)"
          type="button"
          :data-testid="`job-done-commit-${choice.commit}`"
          :aria-disabled="busy !== undefined"
          @click="declare(choice)"
        >
          {{ choice.label }}
        </button>
      </p>
    </div>
    <footer>
      <p role="status" data-testid="job-done-busy">{{ busy }}</p>
      <button type="button" data-testid="job-done-cancel" @click="desk.jobDone.cancel()">
        {{ busy ? 'Close' : 'Cancel' }}
      </button>
      <button
        v-if="!ask"
        type="button"
        class="primary"
        data-testid="job-done-declare"
        title="Ctrl+Enter"
        :aria-disabled="busy !== undefined"
        @click="declare()"
      >
        Mark as done
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.job-done[open] {
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-sizing: border-box;
  width: min(520px, 100vw - 32px);
  max-height: calc(100vh - 32px);
  padding: 20px 24px;
  overflow-y: auto;
  border-radius: 16px;
  overflow-wrap: anywhere;
}
.job-done::backdrop {
  background: rgb(8 9 11 / 0.62);
}
h2 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 500;
}
p {
  margin: 0;
}
label {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 8px;
  border: 1px solid var(--field-border);
  border-radius: 8px;
  background: var(--field);
  color: inherit;
  font: inherit;
  resize: vertical;
}
.hint {
  color: var(--muted);
  font-size: var(--fs);
}
.ask {
  padding: 8px 12px;
  border: 1px solid var(--accent);
  border-radius: 8px;
}
.choices,
footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
}
.choices {
  justify-content: flex-start;
  margin-top: 8px;
}
footer p {
  margin-right: auto;
  color: var(--muted);
}
button {
  padding: 4px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
}
button:hover {
  background: var(--hover);
}
button.primary {
  background: var(--selected);
}
button:focus-visible,
textarea:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
button[aria-disabled='true'] {
  color: var(--muted);
  cursor: default;
}
</style>
