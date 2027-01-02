<script setup lang="ts">
import { computed, nextTick, onUpdated, ref, watch } from 'vue';
import {
  type JobStepView,
  LEVEL_WORDS,
  type StepProblem,
  type UndrawnStep,
} from '@rucher/protocol';
import { type Early, earlyWords } from '../desk/early.ts';
import { direction, stepOf } from '../shell/commands.ts';
import { dragToPan } from '../ui/pan.ts';
import {
  CARD,
  firstNode,
  graphOf,
  LOOP_LABEL,
  neighbour,
  type Node,
  plural,
  problemText,
} from './graph.ts';
import type { RunField, RunRow, StepFields, StepLoad } from './plan.ts';
import StepRun from './StepRun.vue';

const props = defineProps<{
  steps: readonly JobStepView[];
  problems?: readonly StepProblem[] | undefined;
  warnings?: readonly StepProblem[] | undefined;
  undrawn?: readonly UndrawnStep[] | undefined;
  selected: string | null;
  // What the current step may run on, when it can be changed.
  choices?: { step: string; fields: StepFields } | null | undefined;
  load?: StepLoad | null | undefined;
  // Why no step can be changed.
  locked?: string | undefined;
  busy?: boolean | undefined;
  // What a choice of this item shows before the server confirms it.
  early?: ((item: string) => Early | undefined) | undefined;
}>();
const emit = defineEmits<{
  select: [id: string];
  current: [id: string | null];
  set: [step: string, field: RunField, value: string | null];
  agent: [name: string];
  choose: [item: string, option: string];
}>();

const graph = computed(() => graphOf(props.steps, props.problems, props.warnings, props.undrawn));
const current = computed(
  () =>
    graph.value.nodes.find((node) => node.id === props.selected) ?? firstNode(graph.value.nodes),
);
const live = computed(() => graph.value.nodes.some((node) => node.live));
const sending = (item: string): boolean => props.early?.(item)?.effect !== undefined;
const offered = computed(() =>
  (current.value?.choices ?? []).filter(({ item }) => {
    const early = props.early?.(item);
    return early?.effect?.type !== 'leaves' || early.checking;
  }),
);
const doing = computed(() => {
  const words = (current.value?.choices ?? []).map(({ item }) => {
    const early = props.early?.(item);
    return early?.effect ? earlyWords(early) : null;
  });
  return words.find(Boolean) ?? null;
});
const load = computed(() => (props.load?.step === current.value?.id ? props.load : null));
// The rows of the current step when it can be changed, its load last.
const rows = computed((): RunRow[] | null => {
  const id = current.value?.id;
  if (props.locked || !id || props.choices?.step !== id) return null;
  if (!load.value) return props.choices.fields;
  const { label, value, choices } = load.value;
  return [...props.choices.fields, { field: 'load', label, value, choices }];
});
// The load of a step that cannot be changed: as approved, else as its text gives it.
const shownLoad = computed(() => {
  if (current.value?.load) return current.value.load;
  const level = current.value?.level;
  const value = level ? LEVEL_WORDS[level] : load.value?.value;
  const choice = load.value?.choices.find((one) => one.value === value);
  return choice && { name: load.value!.label, ...choice };
});
const graphRoot = ref<HTMLElement | null>(null);
const actions = ref<HTMLElement | null>(null);
const root = ref<HTMLElement | null>(null);
const stepRun = ref<InstanceType<typeof StepRun> | null>(null);
const { movable, panning, hover, press } = dragToPan();
watch(
  () => current.value?.id ?? null,
  (id) => emit('current', id),
  { immediate: true },
);

function card(id: string): HTMLElement | null {
  return root.value?.querySelector(`[data-step="${id}"]`) ?? null;
}

// A focus alone does not scroll to a card already partly in view.
function reach(id: string): void {
  const element = card(id);
  element?.focus();
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

const buttons = (): HTMLButtonElement[] => [...(actions.value?.querySelectorAll('button') ?? [])];

function focus(): void {
  if (current.value) reach(current.value.id);
}

function select(node: Node): void {
  emit('select', node.id);
}

// A click does not focus a button in every engine.
function pick(node: Node): void {
  select(node);
  reach(node.id);
  // With a choice to make, the step stays open on it.
  if (node.live && node.agent !== null && node.choices.length === 0) emit('agent', node.agent);
}

function keydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && live.value && current.value) {
    // Instead of the click a button makes of it.
    event.preventDefault();
    if (event.repeat) return;
    const { agent } = current.value;
    if (offered.value.length > 0) buttons()[0]?.focus();
    else if (agent !== null) emit('agent', agent);
    return;
  }
  if (event.key === 'Enter' && stepRun.value) {
    event.preventDefault();
    if (!event.repeat) stepRun.value.focus();
    return;
  }
  const way = direction(event);
  if (!way || !current.value) return;
  event.preventDefault();
  const next = neighbour(graph.value.nodes, current.value, way);
  if (!next) return;
  select(next);
  reach(next.id);
}

function actionKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    if (!event.repeat) focus();
    return;
  }
  // Held down, it would take the choice the focus just reached.
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
  const way = direction(event);
  if (way !== 'left' && way !== 'right') return;
  event.preventDefault();
  const all = buttons();
  const at = all.indexOf(event.target as HTMLButtonElement);
  all[(at + stepOf(way) + all.length) % all.length]?.focus();
}

// A focus alone leaves a control partly in view where it is, its outline cut.
function reveal(control: Element | null): void {
  if (control?.matches('.detail button:focus-visible')) {
    control.scrollIntoView({ block: 'nearest' });
  }
}

// What an update moves or removes drops the focus.
let held = false;
watch(
  [() => props.steps, () => offered.value.length],
  () => (held = graphRoot.value?.contains(document.activeElement) === true),
);
onUpdated(() => {
  // What the update adds above the focused control, or takes from its box, moves it out.
  void nextTick(() => reveal(document.activeElement));
  if (!held) return;
  held = false;
  void nextTick(() => {
    if (graphRoot.value?.contains(document.activeElement) || !current.value) return;
    card(current.value.id)?.focus({ preventScroll: true });
  });
});

defineExpose({ focus });
</script>

<template>
  <div ref="graphRoot" class="graph" :class="{ live }">
    <div class="scroll" :class="{ movable, panning }" @mouseover="hover" @mousedown="press">
      <div
        ref="root"
        class="canvas"
        role="group"
        :aria-label="`${live ? 'Job' : 'Plan'} graph, ${plural(graph.nodes.length, 'step')}, ${plural(graph.loops.length, 'loop')}`"
        :style="{ width: `${graph.width}px`, height: `${graph.height}px` }"
        data-testid="plan-graph"
        @keydown="keydown"
      >
        <svg aria-hidden="true" :width="graph.width" :height="graph.height">
          <g v-for="edge in graph.edges" :key="edge.id" :class="{ lit: edge.lit }">
            <path :d="edge.line" data-testid="graph-edge" />
            <path :d="edge.head" class="head" />
          </g>
          <g
            v-for="loop in graph.loops"
            :key="loop.id"
            class="back"
            :class="{ lit: loop.lit, active: loop.active }"
          >
            <path :d="loop.line" data-testid="graph-loop" />
            <path :d="loop.head" class="head" />
          </g>
        </svg>
        <p
          v-for="loop in graph.loops"
          :key="loop.id"
          aria-hidden="true"
          class="rounds"
          :class="{ active: loop.active }"
          :style="{ left: `${loop.x}px`, top: `${loop.y}px`, width: `${LOOP_LABEL}px` }"
        >
          <span>{{ loop.text }}</span>
        </p>
        <button
          v-for="node in graph.nodes"
          :key="node.id"
          type="button"
          class="step"
          :class="[
            node.tone,
            {
              current: node.id === current?.id,
              wrong: node.errors.length > 0,
              noted: node.warnings.length > 0,
            },
          ]"
          :style="{
            left: `${node.x}px`,
            top: `${node.y}px`,
            width: `${CARD.width}px`,
            height: `${CARD.height}px`,
          }"
          :tabindex="node.id === current?.id ? 0 : -1"
          :aria-label="node.label"
          :title="node.tip"
          :aria-current="node.id === current?.id ? 'step' : undefined"
          :data-step="node.id"
          @focus="select(node)"
          @click="pick(node)"
        >
          <span class="line">
            <span class="kind">[{{ node.kind }}]</span>
            <span class="state" data-testid="graph-state">
              <span v-if="node.glyph" class="glyph" aria-hidden="true">{{ node.glyph }}</span>
              {{ node.state }}
            </span>
          </span>
          <span class="title" :title="node.title">{{ node.title }}</span>
          <span class="run" :title="node.runTag ?? undefined">{{ node.runTag }}</span>
          <span class="line">
            <span v-if="node.change" class="change" data-testid="graph-change"
              >Δ {{ node.change }}</span
            >
            <span v-else-if="node.heavy">{{ node.heavy }}</span>
            <span v-if="node.marks" class="marks" data-testid="graph-marks"
              >⚠ {{ node.marks }}</span
            >
          </span>
        </button>
      </div>
    </div>
    <section
      v-if="current"
      class="detail"
      tabindex="0"
      aria-label="Selected step"
      data-testid="graph-detail"
      @focusin="reveal($event.target as Element)"
    >
      <h3>{{ current.title }}</h3>
      <template v-if="current.live">
        <p class="now" data-testid="graph-now">{{ current.state }}</p>
        <p v-if="current.why" data-testid="graph-why">{{ current.why }}</p>
        <p v-if="current.change" class="warning">{{ current.change }}</p>
        <p v-if="doing" role="status" data-testid="graph-doing">{{ doing }}</p>
        <div
          v-if="offered.length > 0 || current.agent !== null"
          ref="actions"
          class="actions"
          role="group"
          :aria-label="`Choices for ${current.title}`"
          @keydown="actionKey"
        >
          <button
            v-for="choice in offered"
            :key="`${choice.item}/${choice.option}`"
            type="button"
            :data-testid="`step-choice-${choice.option}`"
            :aria-disabled="busy || sending(choice.item)"
            @click="!busy && !sending(choice.item) && emit('choose', choice.item, choice.option)"
          >
            {{ choice.label }}
          </button>
          <button
            v-if="current.agent !== null"
            type="button"
            data-testid="step-agent"
            @click="emit('agent', current.agent)"
          >
            Open {{ current.agent }}
          </button>
        </div>
      </template>
      <div v-if="!rows && shownLoad" class="load" data-testid="step-load-read">
        <p>
          <span class="muted">{{ shownLoad.name }}</span> {{ shownLoad.label }}
        </p>
        <p class="muted">{{ shownLoad.explanation }}</p>
      </div>
      <p>{{ current.goal }}</p>
      <p v-if="current.reads" class="muted" data-testid="graph-reads">Reads {{ current.reads }}</p>
      <p v-if="current.runTag" class="muted">{{ current.runTag }}</p>
      <p v-if="current.follows.length > 0" class="muted">
        Follows {{ current.follows.join(', ') }}
      </p>
      <p v-for="(one, index) in current.errors" :key="`e${index}`" class="error">
        Error · {{ problemText(one) }}
      </p>
      <p v-for="(one, index) in current.warnings" :key="`w${index}`" class="warning">
        Warning · {{ problemText(one) }}
      </p>
      <p v-if="locked" class="muted" data-testid="graph-locked">{{ locked }}</p>
      <StepRun
        v-if="rows"
        ref="stepRun"
        :key="current.id"
        :title="current.title"
        :fields="rows"
        :busy="busy"
        @set="(field, value) => emit('set', current!.id, field, value)"
        @leave="focus"
      />
    </section>
  </div>
</template>

<style scoped>
.graph {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.scroll {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: auto;
}
.scroll.movable {
  cursor: grab;
}
.scroll.panning,
.scroll.panning .step {
  cursor: grabbing;
}
.canvas {
  position: relative;
  flex: none;
  margin: auto;
}
svg {
  position: absolute;
  inset: 0;
  overflow: visible;
  fill: none;
  stroke-width: 2;
  stroke-linejoin: round;
}
g {
  stroke: var(--border-strong);
}
g.lit {
  stroke: var(--muted-2);
}
g.back > path:not(.head) {
  stroke-dasharray: 5 5;
}
g.back.active {
  stroke: var(--fg-strong);
}
g.back.active > path {
  stroke-dasharray: none;
}
g > .head {
  stroke: none;
  fill: var(--border-strong);
}
g.lit > .head {
  fill: var(--muted-2);
}
g.active > .head {
  fill: var(--fg-strong);
}
p {
  margin: 0;
}
.rounds {
  position: absolute;
  text-align: center;
  font-size: var(--fs-s);
  line-height: 20px;
  color: var(--fg-2);
  white-space: nowrap;
}
.rounds span {
  padding: 0 8px;
  background: var(--panel-2);
}
.rounds.active {
  color: var(--fg-strong);
  font-weight: 600;
}
.step {
  scroll-margin: 24px;
  position: absolute;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 8px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  background: var(--panel-3);
  color: var(--fg-strong);
  font-size: var(--fs-s);
  line-height: 19px;
  text-align: left;
}
.step:hover {
  background: var(--field-border);
}
.step.unstarted {
  border-style: dashed;
  background: none;
  color: var(--muted);
}
.step.working {
  border: 2px solid var(--fg-2);
}
.step.noted {
  border-color: var(--warning);
}
.step.yours {
  border: 2px solid var(--accent);
}
.step.wrong {
  border: 2px solid var(--danger);
}
.step.settled {
  color: var(--fg-2);
}
.step.held {
  border: 2px dotted var(--fg-2);
}
.step.skipped {
  border-style: dotted;
  color: var(--muted);
}
.step.skipped .title {
  text-decoration: line-through;
}
.live .step.yours {
  border-width: 4px;
  padding: 5px 9px;
}
.live .step.yours .state {
  font-weight: 700;
}
.live .step.working .state {
  font-weight: 600;
  color: var(--fg-strong);
}
.step.current {
  background: var(--field-border);
}
.step:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.line {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  min-height: 19px;
}
.kind {
  font-family: var(--mono);
  color: var(--muted);
}
.title,
.run,
.state {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.title,
.run {
  width: 100%;
}
.title {
  font-size: var(--fs-l);
  font-weight: 600;
}
.run {
  color: var(--fg-2);
}
.yours .state {
  color: var(--accent);
}
.glyph {
  margin-right: 4px;
}
.marks {
  margin-left: auto;
}
.wrong .marks,
.error {
  color: var(--danger);
}
.noted:not(.wrong) .marks,
.warning {
  color: var(--warning);
}
.detail {
  flex: none;
  max-height: 45%;
  overflow-y: auto;
  /* Room for the focus outlines, which the scroll box would cut. */
  padding: 10px 4px 4px;
  border-top: 1px solid var(--border-strong);
  overflow-wrap: anywhere;
  font-size: var(--fs-l);
}
.live .detail {
  flex-basis: 30%;
  height: 30%;
}
.now {
  font-weight: 600;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0;
}
.actions button {
  /* Its focus outline scrolls into view with it. */
  scroll-margin: 4px;
  padding: 3px 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: transparent;
  color: var(--fg-strong);
}
.actions button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.actions button[aria-disabled='true'] {
  opacity: 0.5;
  cursor: progress;
}
.change {
  color: var(--warning);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.detail:focus-visible {
  outline: 2px solid var(--focus);
}
h3 {
  margin: 0 0 2px;
  font-size: var(--fs-title);
}
.muted {
  color: var(--muted);
}
.load {
  margin: 6px 0;
}
@media (max-height: 700px) {
  .graph {
    gap: 4px;
  }
  .live .detail {
    flex-basis: 96px;
    height: 96px;
  }
  .detail {
    max-height: 30%;
    padding-top: 4px;
  }
}
</style>
