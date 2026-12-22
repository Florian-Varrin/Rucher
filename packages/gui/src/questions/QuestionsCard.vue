<script setup lang="ts">
import TextEditor from '../ui/TextEditor.vue';
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import type { QuestionData, Thread } from '@rucher/protocol';
import { closesPanel } from '../center/center.ts';
import { createDiscussions } from '../discussion/store.ts';
import { isTyping } from '../shell/commands.ts';
import type { Desk } from '../desk/store.ts';
import {
  LATER,
  nextQuestion,
  optionForKey,
  questionHeader,
  type QuestionOption,
} from './questions.ts';
import { createQuestions } from './store.ts';

const props = defineProps<{ desk: Desk; session: string; agent: string }>();
const emit = defineEmits<{ close: []; discuss: [thread: Thread] }>();
const questions = createQuestions(props.desk);
const discussions = createDiscussions(props.desk);

const root = ref<HTMLElement | null>(null);
const freeField = ref<InstanceType<typeof TextEditor> | null>(null);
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
const options = computed(() => current.value?.options ?? []);
const open = computed(() => state.questions.filter((question) => question.answer === null));
const recommendedOption = computed(() => options.value.find((option) => option.recommended));
const offersFree = computed(() => options.value.some((option) => option.answer === null));

// Back on the recommended choice after each step, for the keyboard.
async function focusFirst(): Promise<void> {
  await nextTick();
  root.value?.querySelector<HTMLElement>('button.recommended, .done button')?.focus();
}

async function load(): Promise<void> {
  try {
    const result = await questions.list(props.session, props.agent);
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
    const result = await questions.answer(props.session, props.agent, question.n, answer);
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

// The supervisor talks it over with the agent in a thread; the item stays open until settled.
async function discuss(): Promise<void> {
  const question = current.value;
  if (!question || state.busy) return;
  state.busy = true;
  try {
    emit('discuss', await discussions.open(props.session, props.agent, 'question', question.n));
  } catch (error) {
    state.error = (error as Error).message;
  } finally {
    state.busy = false;
  }
}

function shortcut(event: KeyboardEvent): void {
  if (closesPanel(event)) {
    event.preventDefault();
    emit('close');
    return;
  }
  if (state.free || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement | null;
  if (isTyping(target)) return;
  const option = optionForKey(event.key, options.value);
  if (option) {
    event.preventDefault();
    void pick(option);
  }
}

onMounted(() => {
  void load().then(focusFirst);
});
</script>

<template>
  <section
    ref="root"
    class="card"
    data-testid="questions-card"
    :aria-label="`Questions of ${agent}`"
    @keydown="shortcut"
  >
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
            <span v-if="option.recommended" class="reco">reco</span>
          </button>
        </li>
      </ol>

      <p v-if="recommendedOption" class="take">
        <button
          type="button"
          class="recommended"
          data-testid="question-take-reco"
          aria-keyshortcuts="a"
          :disabled="state.busy"
          @click="pick(recommendedOption)"
        >
          take the reco (a)
        </button>
      </p>

      <form class="free" @submit.prevent="answerFreely">
        <TextEditor
          v-if="state.free"
          ref="freeField"
          v-model="state.freeText"
          label="Your answer"
          placeholder="Your answer · Enter records it"
          testid="question-free"
          enter-submits
          @submit="answerFreely"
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
            title="Talk it over with the agent; the question stays open until settled"
            @click="discuss"
          >
            Discuss with {{ agent }}
          </button>
        </div>
      </form>
    </template>

    <div v-else-if="state.loaded" class="done" data-testid="questions-done">
      <p v-if="open.length === 0">
        Every question answered{{ state.status ? `: ${agent} moves to ${state.status}` : '' }}.
      </p>
      <p v-else>{{ open.length }} put off for later: {{ agent }} keeps waiting on them.</p>
      <button type="button" data-testid="questions-close" @click="emit('close')">Close</button>
    </div>
  </section>
</template>

<style scoped>
.card {
  padding: 16px 20px;
  font-size: var(--fs);
}
.header {
  margin: 0 0 4px;
  font-family: var(--mono);
  font-size: var(--fs-s);
  color: var(--muted);
}
.badge {
  margin-left: 8px;
}
.text {
  margin: 0;
  font-size: var(--fs-l);
  font-weight: 600;
}
.context {
  margin: 6px 0 0;
  color: var(--muted);
}
.options {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.options button {
  width: 100%;
  text-align: left;
  background: var(--panel-2);
  border-radius: 4px;
  padding: 6px 10px;
}
.options button:hover {
  background: var(--hover);
}
.options button.recommended,
.take button {
  border-color: var(--accent);
}
.reco {
  margin-left: 6px;
  padding: 0 5px;
  border: 1px solid var(--accent);
  border-radius: 3px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--accent);
}
.take {
  margin: 8px 0 0;
}
.take button,
.actions button,
.done button {
  padding: 3px 10px;
  background: var(--panel-2);
}
kbd {
  font-family: var(--mono);
  font-size: var(--fs-s);
  color: var(--muted);
  margin-right: 4px;
}
.free .text-editor {
  margin-top: 8px;
}
.actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
.error {
  color: var(--danger);
}
.done p {
  margin: 12px 0;
}
</style>
