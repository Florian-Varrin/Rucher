<script setup lang="ts">
import { AGENT_MODES, parseThen, WORKFLOW_VIAS, type WorkflowStep } from '@rucher/protocol';
import { computed } from 'vue';
import Pills from '../ui/Pills.vue';
import { chainText, VIA_NOTES } from './chain.ts';
import StepCards from './StepCards.vue';
import { type StepForm, type WorkflowForm, workflowForm } from './draft.ts';

const props = defineProps<{
  form: WorkflowForm;
  kinds: string[];
  // The steps as they resolve now.
  resolved: WorkflowStep[] | null;
  extending: boolean;
  gestures: Record<string, string>;
}>();
const emit = defineEmits<{ changed: [] }>();

function toggle(on: boolean): void {
  if (on) {
    props.form.steps = props.extending
      ? (props.resolved ?? []).map(() => ({}))
      : workflowForm({ steps: props.resolved ?? [{}] }).steps!;
  } else {
    delete props.form.steps;
  }
  emit('changed');
}

function add(): void {
  props.form.steps!.push({});
  emit('changed');
}

function remove(index: number): void {
  props.form.steps!.splice(index, 1);
  emit('changed');
}

function move(index: number, by: -1 | 1): void {
  const steps = props.form.steps!;
  const [step] = steps.splice(index, 1);
  steps.splice(index + by, 0, step!);
  emit('changed');
}

function setLoop(step: StepForm, on: boolean): void {
  if (on) step.loop = { back: 'resume source' };
  else delete step.loop;
  emit('changed');
}

function setRounds(step: StepForm, text: string): void {
  const rounds = Number.parseInt(text, 10);
  if (Number.isFinite(rounds) && rounds > 0) step.loop!.rounds = rounds;
  else delete step.loop!.rounds;
}

function baseLabel(index: number): string {
  if (!props.extending) return '(none)';
  const kind = props.resolved?.[index]?.kind;
  return kind ? `(base: ${kind})` : '(base)';
}

function badThen(text: string | undefined): boolean {
  return Boolean(text?.trim()) && !parseThen(text!.trim());
}

const chain = computed(() =>
  chainText(
    (props.form.steps ?? []).map((step, index) => ({
      ...props.resolved?.[index],
      ...Object.fromEntries(Object.entries(step).filter(([, value]) => value !== undefined)),
    })) as WorkflowStep[],
  ),
);

function setStep(step: StepForm, key: 'kind' | 'via' | 'mode', value: string | string[]): void {
  (step as Record<string, unknown>)[key] = value === '' ? undefined : value;
  emit('changed');
}
</script>

<template>
  <section class="steps" data-testid="workflow-form">
    <label class="set">
      <input
        type="checkbox"
        :checked="form.steps !== undefined"
        aria-label="Set Steps in this file"
        data-testid="set-steps"
        @change="toggle(($event.target as HTMLInputElement).checked)"
      />
      Steps
    </label>
    <div v-if="form.steps === undefined" data-testid="inherited-steps">
      <p class="chain">{{ chainText(resolved ?? []) }}</p>
      <StepCards :steps="resolved ?? []" :kinds="kinds" :gestures="gestures" />
    </div>
    <template v-else>
      <p class="chain" data-testid="chain-line">{{ chain }}</p>
      <p v-if="extending" class="hint">
        Steps merge with the base's by index: a field left empty keeps the base step's.
      </p>
      <ol class="cards">
        <li
          v-for="(step, index) in form.steps"
          :key="index"
          class="card"
          :data-testid="`step-${index}`"
        >
          <span class="index">{{ index + 1 }}</span>
          <div class="body">
            <div class="line">
              <span class="key">via</span>
              <Pills
                :model-value="step.via"
                :label="`Step ${index + 1} via`"
                :options="WORKFLOW_VIAS"
                clearable
                @update:model-value="setStep(step, 'via', $event)"
              />
              <span class="note">{{ step.via ? VIA_NOTES[step.via] : 'default' }}</span>
            </div>
            <div class="line">
              <span class="key">type</span>
              <Pills
                :model-value="step.kind"
                :label="`Step ${index + 1} kind`"
                :options="kinds"
                clearable
                @update:model-value="setStep(step, 'kind', $event)"
              />
              <span v-if="!step.kind" class="note">{{ baseLabel(index) }}</span>
            </div>
            <div class="line">
              <span class="key">mode</span>
              <Pills
                :model-value="step.mode"
                :label="`Step ${index + 1} mode`"
                :options="AGENT_MODES"
                clearable
                @update:model-value="setStep(step, 'mode', $event)"
              />
              <span v-if="!step.mode" class="note">kind's</span>
            </div>
            <div class="line">
              <input
                v-model="step.run"
                :aria-label="`Step ${index + 1} run`"
                placeholder="run: harness/model"
              />
              <input
                v-model="step.then"
                :aria-label="`Step ${index + 1} then`"
                :aria-invalid="badThen(step.then)"
                placeholder="then: next step's arrival"
              />
            </div>
            <div class="line">
              <label>
                <input
                  type="checkbox"
                  :checked="step.loop !== undefined"
                  :aria-label="`Step ${index + 1} loops back`"
                  @change="setLoop(step, ($event.target as HTMLInputElement).checked)"
                />
                loop
              </label>
              <template v-if="step.loop">
                <input
                  v-model="step.loop.back"
                  :aria-label="`Step ${index + 1} loop back`"
                  :aria-invalid="badThen(step.loop.back)"
                  placeholder="back"
                />
                <input
                  type="number"
                  min="1"
                  :value="step.loop.rounds ?? ''"
                  :aria-label="`Step ${index + 1} loop rounds`"
                  placeholder="rounds"
                  @input="setRounds(step, ($event.target as HTMLInputElement).value)"
                />
              </template>
            </div>
            <p v-if="step.kind && gestures[step.kind]" class="note">
              supervisor gesture before the next step: {{ gestures[step.kind] }}
            </p>
          </div>
          <span class="buttons">
            <button
              type="button"
              :aria-label="`Move step ${index + 1} up`"
              :disabled="index === 0"
              @click="move(index, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              :aria-label="`Move step ${index + 1} down`"
              :disabled="index === form.steps.length - 1"
              @click="move(index, 1)"
            >
              ↓
            </button>
            <button
              type="button"
              :aria-label="`Remove step ${index + 1}`"
              :disabled="form.steps.length === 1"
              @click="remove(index)"
            >
              ✕
            </button>
          </span>
        </li>
      </ol>
      <button type="button" data-testid="add-step" @click="add">Add a step</button>
    </template>
  </section>
</template>

<style scoped>
.steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.set {
  color: var(--muted, #9c9c96);
  font-size: var(--fs, 12px);
}
.chain {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg, #131417);
  border: 1px solid var(--border, #2c2e34);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-l, 13px);
}
.cards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card {
  display: flex;
  gap: 14px;
  padding: 12px 16px;
  border: 1px solid var(--border, #2c2e34);
  border-radius: 8px;
  background: var(--panel, #17181b);
}
.index {
  font-family: var(--mono, ui-monospace, monospace);
  color: var(--muted, #9c9c96);
  width: 1rem;
}
.body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.line input:not([type]) {
  flex: 1;
  min-width: 10rem;
}
.key,
.note,
.hint {
  color: var(--muted, #9c9c96);
  font-size: var(--fs-s, 11px);
  margin: 0;
}
.buttons {
  display: flex;
  gap: 6px;
  align-self: flex-start;
}
[aria-invalid='true'] {
  outline: 1px solid var(--warning, #f59e0b);
}
</style>
