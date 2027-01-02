<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Desk } from '../desk/store.ts';
import { notesOf } from '../modal/graph.ts';
import PlanGraph from '../modal/PlanGraph.vue';
import { createPlanView, type RunField } from '../modal/plan.ts';
import { changed, type Modal } from '../modal/store.ts';

const props = defineProps<{
  desk: Desk;
  modal: Modal;
  session: string;
  agent: string;
  version?: number | undefined;
  unsaved?: 'here' | 'elsewhere' | undefined;
}>();

const view = createPlanView(props.desk, props.modal, props.session, props.agent);
const state = view.state;
const root = ref<HTMLElement | null>(null);
const graph = ref<InstanceType<typeof PlanGraph> | null>(null);
const selected = ref<string | null>(null);
const current = ref<string | null>(null);
const cramped = ref(false);
const steps = computed(() => state.plan?.steps ?? state.plan?.draft ?? []);
const drawn = computed(() => steps.value.length > 0);
const shown = computed(() => drawn.value && !cramped.value);
const notes = computed(() =>
  notesOf(state.plan?.problems, state.plan?.warnings, state.plan?.undrawn),
);
const partial = computed(() => {
  const left = state.plan?.undrawn?.length ?? 0;
  if (left === 0) return null;
  return `${steps.value.length} of ${steps.value.length + left} steps shown`;
});
const elsewhere = computed(
  () =>
    props.unsaved === 'elsewhere' ||
    props.modal.pending(props.session, props.agent) === 'elsewhere',
);
const held = computed(() => view.edit());
const editBlocks = computed(() => {
  const currentEdit = held.value;
  return Boolean(currentEdit && (changed(currentEdit) || currentEdit.refused));
});
const choices = computed(() =>
  elsewhere.value || props.unsaved || editBlocks.value ? null : state.choices,
);
const locked = computed(() => {
  if (state.plan?.stepEdit?.refused) return state.plan.stepEdit.refused;
  if (props.unsaved || editBlocks.value) return 'Save or discard the unsaved edit first.';
  return undefined;
});
const missing = computed(() => {
  if (!state.plan || drawn.value) return null;
  if (state.plan.problems?.length) return 'No graph to show: the steps block was refused.';
  return 'This plan has no graph: it has no steps block.';
});
const dropped = computed(() => {
  if (!state.dropped) return null;
  const who = state.dropped.author === 'session' ? "the session's" : 'your';
  return `${props.agent} handed in without ${who} edit (version ${state.dropped.version}) · Ctrl+O to compare`;
});

watch(
  () => [current.value, state.plan, JSON.stringify(props.desk.state.snapshot?.harnesses)] as const,
  () => void view.choose(current.value),
);
watch(
  () => props.version,
  () => void view.load(),
);
watch(
  () => props.desk.state.connection,
  (connection) => {
    if (connection === 'open') void view.load();
  },
);

function measure(): void {
  const height = root.value?.clientHeight ?? 0;
  cramped.value = drawn.value && height > 0 && height < 140;
}

let sized: ResizeObserver | null = null;
onMounted(() => {
  void view.load();
  if (typeof ResizeObserver === 'undefined') return;
  sized = new ResizeObserver(() => {
    requestAnimationFrame(measure);
  });
  if (root.value) sized.observe(root.value);
});
onBeforeUnmount(() => sized?.disconnect());

function focus(): void {
  graph.value?.focus();
}

async function setStep(step: string, field: RunField, value: string | null): Promise<void> {
  const currentEdit = view.edit();
  if (currentEdit && !changed(currentEdit) && !currentEdit.refused) view.discard();
  await view.setStep(step, field, value);
}

defineExpose({ focus, drawn: shown, settled: view.settled });
</script>

<template>
  <div ref="root" class="plan-approval" data-testid="plan-approval">
    <p
      v-if="state.saveError ?? state.error"
      class="error"
      role="alert"
      data-testid="plan-approval-error"
    >
      {{ state.saveError ?? state.error }}
    </p>
    <p v-if="!state.plan && !state.error" data-testid="plan-approval-loading">
      Loading the plan graph…
    </p>
    <p v-if="dropped" class="stale" role="alert" data-testid="plan-approval-dropped">
      {{ dropped }}
    </p>
    <div v-if="notes.length > 0" class="notes" tabindex="0" data-testid="plan-approval-notes">
      <p v-if="partial" data-testid="plan-approval-partial">{{ partial }}</p>
      <ul>
        <li v-for="(note, index) in notes" :key="index" :class="note.error ? 'error' : 'stale'">
          {{ note.text }}
        </li>
      </ul>
    </div>
    <p v-if="missing" class="stale" role="status" data-testid="plan-approval-missing">
      {{ missing }}
    </p>
    <p v-else-if="cramped" class="stale" role="status" data-testid="plan-approval-cramped">
      The graph needs more room · Ctrl+O to read
    </p>
    <PlanGraph
      v-else-if="drawn"
      ref="graph"
      :steps="steps"
      :problems="state.plan?.problems"
      :warnings="state.plan?.warnings"
      :undrawn="state.plan?.undrawn"
      :selected="selected"
      :choices="choices"
      :load="state.load"
      :locked="locked"
      :busy="state.saving"
      @select="selected = $event"
      @current="current = $event"
      @set="setStep"
    />
  </div>
</template>

<style scoped>
.plan-approval {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
.plan-approval :deep(.graph) {
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
.plan-approval :deep(.scroll) {
  flex: 1 1 0;
  min-height: 6.5rem;
}
.plan-approval :deep(.detail) {
  flex: 0 1 auto;
  max-height: 52%;
  min-height: 0;
  overflow-y: auto;
}
.plan-approval :deep(.detail h3),
.plan-approval :deep(.detail > p:not(.error):not(.warning)) {
  display: none;
}
.plan-approval :deep(.graph:has([data-testid='step-run']) .scroll) {
  min-height: 5.5rem;
}
.plan-approval :deep(.detail:has([data-testid='step-run'])) {
  flex: 1 1 auto;
  min-height: 8.5rem;
  max-height: 64%;
}
.notes {
  flex: none;
  max-height: 1.6em;
  overflow-y: auto;
  overflow-wrap: anywhere;
  font-size: var(--fs);
}
.notes ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
p {
  margin: 0;
}
.error {
  color: var(--danger);
}
.stale {
  color: var(--accent);
}
@media (max-height: 700px) {
  .plan-approval {
    gap: 4px;
  }
  .notes {
    max-height: 1.4em;
  }
  .plan-approval :deep(.scroll) {
    min-height: 6.5rem;
  }
  .plan-approval :deep(.detail) {
    max-height: 55%;
  }
}
</style>
