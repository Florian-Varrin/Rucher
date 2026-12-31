<script setup lang="ts">
import type { JobStepView } from '@rucher/protocol';
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import JobDone from '../desk/JobDone.vue';
import type { Desk } from '../desk/store.ts';
import { treeOf } from '../tree/tree.ts';
import { movingOf } from './moving.ts';
import PlanGraph from './PlanGraph.vue';
import { coalesced } from './read.ts';

const props = defineProps<{
  desk: Desk;
  session: string;
  job: number;
  step?: string | null | undefined;
}>();
const emit = defineEmits<{ agent: [name: string, step: string | null] }>();

const state = reactive({
  steps: null as JobStepView[] | null,
  error: null as string | null,
  // A choice that was refused: reading the job again says nothing of it.
  replyError: null as string | null,
  busy: false,
});
const selected = ref<string | null>(props.step ?? null);
const current = ref<string | null>(null);
const graph = ref<InstanceType<typeof PlanGraph> | null>(null);
const reading = ref<HTMLElement | null>(null);

const load = coalesced(async () => {
  try {
    const { steps } = await props.desk.request('job.show', {
      session: props.session,
      job: props.job,
    });
    Object.assign(state, { steps, error: null });
  } catch (error) {
    state.error = (error as Error).message;
  }
});

async function answer(item: string, option: string): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  state.replyError = null;
  try {
    await props.desk.request(
      'pending.reply',
      { session: props.session, item, option },
      { timeoutMs: 10 * 60_000 },
    );
  } catch (error) {
    state.replyError = (error as Error).message;
  }
  await load();
  state.busy = false;
}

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
      @choose="answer"
    />
    <div v-else ref="reading" class="reading" tabindex="-1">
      <p v-if="!state.error">Loading…</p>
    </div>
  </div>
</template>

<style scoped src="./view.css"></style>
<style scoped>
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
