<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import type { QuestionData } from '@rucher/protocol';
import type { Pupitre } from '../pupitre/store.ts';
import {
  DISCUSS,
  LATER,
  nextQuestion,
  questionHeader,
  type QuestionOption,
  questionOptions,
} from './questions.ts';

const props = defineProps<{ pupitre: Pupitre; session: string; agent: string }>();
const emit = defineEmits<{ close: []; discuss: [] }>();

const dialog = ref<HTMLDialogElement | null>(null);
const freeField = ref<HTMLTextAreaElement | null>(null);
const state = reactive({
  questions: [] as QuestionData[],
  discussing: [] as number[],
  putOff: new Set<number>(),
  loaded: false,
  busy: false,
  error: null as string | null,
  free: false,
  freeText: '',
  // Set once every question is answered.
  status: null as string | null,
});

const current = computed(() => nextQuestion(state.questions, state.discussing, state.putOff));
const options = computed(() => (current.value ? questionOptions(current.value) : []));
const open = computed(() => state.questions.filter((question) => question.answer === null));
const offersFree = computed(() => options.value.some((option) => option.answer === null));

// Back on the recommended choice after each step, for the keyboard.
async function focusFirst(): Promise<void> {
  await nextTick();
  dialog.value?.querySelector<HTMLElement>('button.recommended, .done button')?.focus();
}

async function load(): Promise<void> {
  try {
    const result = await props.pupitre.request('questions.list', {
      session: props.session,
      agent: props.agent,
      all: true,
    });
    state.questions = result.questions;
    state.discussing = result.discussing;
    state.error = null;
  } catch (error) {
    state.error = (error as Error).message;
  }
  state.loaded = true;
}

async function record(answer: string): Promise<boolean> {
  const question = current.value;
  if (!question || state.busy) return false;
  state.busy = true;
  try {
    const result = await props.pupitre.request('questions.answer', {
      session: props.session,
      agent: props.agent,
      answers: [{ n: question.n, answer }],
    });
    if (answer === LATER) state.putOff.add(question.n);
    state.status = result.status;
    state.free = false;
    state.freeText = '';
    await load();
    return true;
  } catch (error) {
    state.error = (error as Error).message;
    return false;
  } finally {
    state.busy = false;
    void focusFirst();
  }
}

async function pick(option: QuestionOption): Promise<void> {
  if (option.answer !== null) {
    await record(option.answer);
    return;
  }
  state.free = true;
  await nextTick();
  freeField.value?.focus();
}

async function answerFreely(): Promise<void> {
  const text = state.freeText.trim();
  if (text) await record(text);
}

// The human talks it over with the main; the item stays open until settled.
async function discuss(): Promise<void> {
  if (await record(DISCUSS)) emit('discuss');
}

function shortcut(event: KeyboardEvent): void {
  if (state.free || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement | null;
  if (target?.tagName === 'TEXTAREA' || target?.tagName === 'INPUT') return;
  const index = Number(event.key) - 1;
  const option = options.value[index];
  if (option) {
    event.preventDefault();
    void pick(option);
  }
}

onMounted(() => {
  dialog.value?.showModal();
  void load().then(focusFirst);
});
</script>

<template>
  <dialog
    ref="dialog"
    class="card"
    data-testid="questions-card"
    aria-labelledby="questions-title"
    @close="emit('close')"
    @keydown="shortcut"
  >
    <header>
      <h2 id="questions-title">Questions of {{ agent }}</h2>
      <button type="button" class="close" aria-label="Close the questions" @click="dialog?.close()">
        ✕
      </button>
    </header>

    <p v-if="state.error" class="error" role="alert" data-testid="questions-error">
      {{ state.error }}
    </p>

    <template v-if="current">
      <p class="header" data-testid="question-header">
        {{ questionHeader(current) }}
        <span v-if="state.discussing.includes(current.n)" class="badge">💬 discussing</span>
      </p>
      <p class="text" data-testid="question-text">
        Question {{ current.n }}/{{ current.total }}: {{ current.text }}
      </p>
      <p v-if="current.context" class="context">{{ current.context }}</p>

      <ol class="options" aria-label="Answers">
        <li v-for="(option, index) in options" :key="option.label">
          <button
            type="button"
            :class="{ recommended: option.recommended }"
            :data-testid="`question-option-${index + 1}`"
            :aria-keyshortcuts="String(index + 1)"
            :disabled="state.busy"
            @click="pick(option)"
          >
            <kbd aria-hidden="true">{{ index + 1 }}</kbd> {{ option.label }}
          </button>
        </li>
      </ol>

      <form class="free" @submit.prevent="answerFreely">
        <textarea
          v-if="state.free"
          ref="freeField"
          v-model="state.freeText"
          rows="2"
          aria-label="Your answer"
          placeholder="Your answer · Enter records it"
          data-testid="question-free"
          @keydown.enter.exact.prevent="answerFreely"
        />
        <div class="actions">
          <button
            v-if="!state.free && !offersFree"
            type="button"
            data-testid="question-free-open"
            :disabled="state.busy"
            @click="pick({ label: '', answer: null, recommended: false })"
          >
            Answer in my words
          </button>
          <button
            v-if="state.free"
            type="submit"
            data-testid="question-free-send"
            :disabled="state.busy || !state.freeText.trim()"
          >
            Record the answer
          </button>
          <button
            type="button"
            data-testid="question-discuss"
            :disabled="state.busy"
            title="Talk it over in the main's chat; the question stays open until settled"
            @click="discuss"
          >
            Discuss with the main
          </button>
        </div>
      </form>
    </template>

    <div v-else-if="state.loaded" class="done" data-testid="questions-done">
      <p v-if="open.length === 0">
        Every question answered{{ state.status ? `: ${agent} moves to ${state.status}` : '' }}.
      </p>
      <p v-else>{{ open.length }} put off for later: {{ agent }} keeps waiting on them.</p>
      <button type="button" data-testid="questions-close" @click="dialog?.close()">Close</button>
    </div>
  </dialog>
</template>

<style scoped>
.card {
  width: min(36rem, 90vw);
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--fg);
  padding: 0.8rem 1rem 1rem;
}
.card::backdrop {
  background: rgb(0 0 0 / 35%);
}
header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
h2 {
  margin: 0;
  font-size: 1rem;
}
.close {
  all: unset;
  cursor: pointer;
  color: var(--muted);
  padding: 0 0.3rem;
}
.header {
  margin: 0.8rem 0 0.2rem;
  font-size: 0.75rem;
  color: var(--muted);
  font-family: var(--mono);
}
.badge {
  margin-left: 0.5rem;
}
.text {
  margin: 0;
  font-weight: 600;
}
.context {
  margin: 0.3rem 0 0;
  color: var(--muted);
}
.options {
  list-style: none;
  margin: 0.8rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.options button {
  font: inherit;
  width: 100%;
  text-align: left;
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 6px;
  padding: 0.35rem 0.6rem;
  cursor: pointer;
}
.options button:hover {
  background: var(--hover);
}
.options button.recommended {
  border-color: var(--accent);
}
kbd {
  font-family: var(--mono);
  font-size: 0.75rem;
  color: var(--muted);
  margin-right: 0.3rem;
}
.free textarea {
  width: 100%;
  box-sizing: border-box;
  margin-top: 0.6rem;
  font: inherit;
  background: var(--field);
  color: inherit;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.4rem;
}
.actions {
  display: flex;
  gap: 0.4rem;
  margin-top: 0.6rem;
}
.actions button,
.done button {
  font: inherit;
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 4px;
  padding: 0.2rem 0.7rem;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--accent);
}
.error {
  color: var(--danger);
}
.done p {
  margin: 0.8rem 0;
}
</style>
