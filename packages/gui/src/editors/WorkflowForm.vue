<script setup lang="ts">
import { AGENT_MODES, parseThen, WORKFLOW_VIAS, type WorkflowStep } from '@rucher/protocol';
import { type StepForm, type WorkflowForm, workflowForm } from './draft.ts';

const props = defineProps<{
  form: WorkflowForm;
  kinds: string[];
  // The steps as they resolve now.
  resolved: WorkflowStep[] | null;
  extending: boolean;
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

function resolvedText(step: WorkflowStep): string {
  return [
    step.via ? `${step.via} ${step.kind}` : step.kind,
    step.mode,
    step.then && `then ${step.then}`,
    step.loop && `loop back ${step.loop.back}${step.loop.rounds ? ` ×${step.loop.rounds}` : ''}`,
    step.loop?.exhausted && `then ${step.loop.exhausted}`,
  ]
    .filter(Boolean)
    .join(' · ');
}
</script>

<template>
  <fieldset class="steps" data-testid="workflow-form">
    <legend>
      <label>
        <input
          type="checkbox"
          :checked="form.steps !== undefined"
          aria-label="Set Steps in this file"
          data-testid="set-steps"
          @change="toggle(($event.target as HTMLInputElement).checked)"
        />
        Steps
      </label>
    </legend>
    <ol v-if="form.steps === undefined" class="inherited" data-testid="inherited-steps">
      <li v-for="(step, index) in resolved ?? []" :key="index">{{ resolvedText(step) }}</li>
    </ol>
    <template v-else>
      <p v-if="extending" class="hint">
        Steps merge with the base's by index: a field left empty keeps the base step's.
      </p>
      <ol>
        <li
          v-for="(step, index) in form.steps"
          :key="index"
          class="step"
          :data-testid="`step-${index}`"
        >
          <div class="row">
            <span class="index">{{ index + 1 }}</span>
            <select v-model="step.kind" :aria-label="`Step ${index + 1} kind`">
              <option :value="undefined">{{ baseLabel(index) }}</option>
              <option v-for="kind in kinds" :key="kind" :value="kind">{{ kind }}</option>
            </select>
            <select v-model="step.via" :aria-label="`Step ${index + 1} via`">
              <option :value="undefined">via (default)</option>
              <option v-for="via in WORKFLOW_VIAS" :key="via" :value="via">{{ via }}</option>
            </select>
            <select v-model="step.mode" :aria-label="`Step ${index + 1} mode`">
              <option :value="undefined">mode (kind's)</option>
              <option v-for="mode in AGENT_MODES" :key="mode" :value="mode">{{ mode }}</option>
            </select>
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
          </div>
          <div class="row">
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
          <div class="row">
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
        </li>
      </ol>
      <button type="button" data-testid="add-step" @click="add">Add a step</button>
    </template>
  </fieldset>
</template>

<style scoped>
.steps {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.3rem 0.6rem 0.5rem;
}
legend {
  font-size: 0.85rem;
}
ol {
  margin: 0;
  padding-left: 1.2rem;
}
.inherited {
  color: var(--muted);
}
.step {
  list-style: none;
  margin-left: -1.2rem;
  padding: 0.4rem 0;
  border-bottom: 1px solid var(--border);
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  margin: 0.15rem 0;
}
.row input:not([type]) {
  flex: 1;
  min-width: 10rem;
}
.index {
  font-family: var(--mono);
  color: var(--muted);
  width: 1.2rem;
}
.buttons {
  margin-left: auto;
}
[aria-invalid='true'] {
  outline: 1px solid var(--warning);
}
.hint {
  margin: 0.2rem 0;
  color: var(--muted);
  font-size: 0.8rem;
}
</style>
