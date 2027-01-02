<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import JobDone from '../desk/JobDone.vue';
import type { Desk } from '../desk/store.ts';
import { treeOf } from '../tree/tree.ts';
import { choiceEarly } from './choose.ts';
import { createJobView } from './job.ts';
import { movingOf } from './moving.ts';
import PlanGraph from './PlanGraph.vue';
import Destination from '../ui/Destination.vue';

const props = defineProps<{
  desk: Desk;
  session: string;
  job: number;
  step?: string | null | undefined;
}>();
const emit = defineEmits<{ agent: [name: string, step: string | null] }>();

const { state, load, answer } = createJobView(props.desk, props.session, props.job);
const selected = ref<string | null>(props.step ?? null);
const current = ref<string | null>(null);
const graph = ref<InstanceType<typeof PlanGraph> | null>(null);
const reading = ref<HTMLElement | null>(null);

const view = computed(() =>
  treeOf(props.desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === props.session)
    ?.view?.jobs.find((one) => one.id === props.job),
);
watch(
  () => movingOf(props.desk.state, props.session),
  () => void load(),
);
const stale = computed(() => props.desk.state.connection !== 'open' && state.steps !== null);
watch(
  () => props.desk.state.connection,
  (connection) => {
    if (connection === 'open') void load();
  },
);

function focus(): void {
  if (graph.value) graph.value.focus();
  else reading.value?.focus();
}
watch(
  () => state.steps !== null,
  () => void nextTick(focus),
);
onMounted(() => {
  focus();
  void load();
});

defineExpose({ focus, head: { wide: true } });
</script>

<template>
  <div class="view" data-testid="job-graph">
    <Destination
      v-if="view?.destination"
      class="lands"
      :destination="view.destination"
      data-testid="job-graph-destination"
    />
    <div class="news">
      <p v-if="state.replyError ?? state.error" class="error" role="alert">
        {{ state.replyError ?? state.error }}
      </p>
      <p v-if="stale" class="stale" role="alert">
        Not connected: these states are the last ones read.
      </p>
    </div>
    <JobDone
      v-if="view"
      class="end"
      :desk="desk"
      :session="session"
      :job="view"
      @agent="emit('agent', $event, current)"
    />
    <PlanGraph
      v-if="state.steps"
      ref="graph"
      :steps="state.steps"
      :selected="selected"
      :busy="state.busy"
      @select="selected = $event"
      @current="current = $event"
      @agent="emit('agent', $event, current)"
      :early="(item) => choiceEarly(desk, session, item)"
      @choose="answer"
    />
    <div v-else ref="reading" class="reading" tabindex="-1">
      <p v-if="!state.error">Loading…</p>
    </div>
  </div>
</template>

<style scoped src="./view.css"></style>
<style scoped>
.lands {
  flex: none;
}
/* Its room is kept, so that what it says moves nothing. */
.news {
  flex: none;
  height: 3em;
  overflow-y: auto;
}
.news p {
  margin: 0;
}
.end {
  flex: none;
  max-height: 40%;
  overflow-y: auto;
  /* Room for the focus outline, which the scroll box would cut. */
  padding: 4px;
}
@media (max-height: 700px) {
  .view {
    gap: 6px;
    padding-block: 8px;
  }
  .news {
    height: 1.5em;
  }
}
</style>
