<script setup lang="ts">
import type { PendingOption, PermissionQuestion } from '@rucher/protocol';
import { computed, nextTick, onMounted, ref } from 'vue';
import { permissionAnswers } from '../desk/permission.ts';
import { direction, stepOf } from '../shell/commands.ts';

// The harness's questions when one pick cannot answer them.
const props = defineProps<{
  questions: PermissionQuestion['questions'];
  // What the item offers besides answering.
  options: readonly PendingOption[];
  disabled: boolean;
  // Held by the caller: they outlive this form.
  picks: Readonly<Record<number, readonly string[]>>;
  free: Readonly<Record<number, string>>;
}>();
const emit = defineEmits<{
  toggle: [question: number, labels: string[]];
  write: [question: number, text: string];
  answer: [answers: Record<string, string | string[]>];
  pick: [option: string];
}>();
const answers = computed(() => permissionAnswers(props.questions, props.picks, props.free));
const form = ref<HTMLFormElement | null>(null);

function toggle(question: number, label: string, multi: boolean): void {
  const current = props.picks[question] ?? [];
  if (!multi) emit('toggle', question, [label]);
  else
    emit(
      'toggle',
      question,
      current.includes(label) ? current.filter((item) => item !== label) : [...current, label],
    );
}

function submit(): void {
  if (answers.value && !props.disabled) emit('answer', answers.value);
}

// The rows of the choices, without picking: Space picks.
function move(event: KeyboardEvent): void {
  const element = event.target as HTMLElement;
  const way = element.matches('[data-choice]') ? direction(event) : null;
  if (!way) return;
  const rows = [...form.value!.querySelectorAll<HTMLElement>('[data-choice]')];
  const at = rows.indexOf(element) + stepOf(way);
  rows[(at + rows.length) % rows.length]!.focus();
  event.preventDefault();
  event.stopPropagation();
}

// Not the focus: WebKit leaves it where it was on a click.
function enter(event: Event): void {
  (event.currentTarget as HTMLElement).parentElement!.querySelector('input')!.focus();
}

// The free answer of the question in focus, else of the first one.
function write(): void {
  const held = document.activeElement?.closest('fieldset');
  (held ?? form.value)?.querySelector<HTMLElement>('.other input')?.focus();
}

defineExpose({ write });

onMounted(() => void nextTick(() => form.value?.querySelector('input')?.focus()));
</script>

<template>
  <form ref="form" data-testid="ask-form" @submit.prevent="submit" @keydown="move">
    <div class="questions">
      <fieldset
        v-for="(question, index) in questions"
        :key="index"
        :data-testid="`ask-question-${index + 1}`"
      >
        <legend>{{ question.header ? `${question.header} · ` : '' }}{{ question.text }}</legend>
        <label v-for="(option, at) in question.options" :key="option.label">
          <input
            data-choice
            :type="question.multiSelect ? 'checkbox' : 'radio'"
            :name="`ask-${index}`"
            :checked="picks[index]?.includes(option.label) ?? false"
            :data-testid="`ask-option-${index + 1}-${at + 1}`"
            @change="toggle(index, option.label, question.multiSelect)"
          />
          <span>
            {{ option.label }}
            <span v-if="option.description" class="muted">· {{ option.description }}</span>
          </span>
        </label>
        <div class="other" data-row>
          <button
            type="button"
            data-enter
            data-choice
            :aria-label="`Write another answer to: ${question.text}`"
            aria-keyshortcuts="i"
            @click="enter"
          >
            i
          </button>
          <input
            :value="free[index] ?? ''"
            @input="emit('write', index, ($event.target as HTMLInputElement).value)"
            :aria-label="`Other answer to: ${question.text}`"
            placeholder="Other: your own answer"
            :data-testid="`ask-other-${index + 1}`"
          />
        </div>
      </fieldset>
    </div>
    <div class="buttons">
      <button type="submit" data-testid="ask-answer" :disabled="disabled || !answers">
        Answer
      </button>
      <button
        v-for="option in options"
        :key="option.id"
        type="button"
        :data-testid="`ask-${option.id}`"
        :disabled="disabled"
        @click="emit('pick', option.id)"
      >
        {{ option.label }}
      </button>
    </div>
  </form>
</template>

<style scoped>
form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.questions {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
}
fieldset {
  border: 0;
  margin: 0 0 8px;
  padding: 0;
}
legend {
  font-weight: 500;
  padding: 0;
}
label {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 3px 12px;
}
.other {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 4px;
  padding-left: 12px;
}
.other button {
  flex: none;
  width: 13px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
}
.other input {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
}
.muted {
  color: var(--muted);
}
.buttons {
  display: flex;
  flex: none;
  gap: 8px;
}
.buttons button {
  padding: 2px 12px;
}
</style>
