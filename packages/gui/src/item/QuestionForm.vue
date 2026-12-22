<script setup lang="ts">
import type { PendingOption, PermissionQuestion } from '@rucher/protocol';
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { permissionAnswers } from '../desk/permission.ts';

// The harness's questions when one pick cannot answer them.
const props = defineProps<{
  questions: PermissionQuestion['questions'];
  // What the item offers besides answering.
  options: readonly PendingOption[];
  disabled: boolean;
}>();
const emit = defineEmits<{
  answer: [answers: Record<string, string | string[]>];
  pick: [option: string];
}>();
const picks = reactive<Record<number, string[]>>({});
const free = reactive<Record<number, string>>({});
const answers = computed(() => permissionAnswers(props.questions, picks, free));
const form = ref<HTMLFormElement | null>(null);

function toggle(question: number, label: string, multi: boolean): void {
  const current = picks[question] ?? [];
  if (!multi) picks[question] = [label];
  else
    picks[question] = current.includes(label)
      ? current.filter((item) => item !== label)
      : [...current, label];
}

function submit(): void {
  if (answers.value && !props.disabled) emit('answer', answers.value);
}

onMounted(() => void nextTick(() => form.value?.querySelector('input')?.focus()));
</script>

<template>
  <form ref="form" data-testid="ask-form" @submit.prevent="submit">
    <fieldset
      v-for="(question, index) in questions"
      :key="index"
      :data-testid="`ask-question-${index + 1}`"
    >
      <legend>{{ question.header ? `${question.header} · ` : '' }}{{ question.text }}</legend>
      <label v-for="(option, at) in question.options" :key="option.label">
        <input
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
      <input
        v-model="free[index]"
        class="other"
        :aria-label="`Other answer to: ${question.text}`"
        placeholder="Other: your own answer"
        :data-testid="`ask-other-${index + 1}`"
      />
    </fieldset>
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
  box-sizing: border-box;
  width: 100%;
  margin-top: 4px;
  padding: 3px 8px;
}
.muted {
  color: var(--muted);
}
.buttons {
  display: flex;
  gap: 8px;
}
.buttons button {
  padding: 2px 12px;
}
</style>
