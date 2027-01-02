<script setup lang="ts">
import type { JobView } from '@rucher/protocol';
import { computed, ref, watch } from 'vue';
import { worksWords } from './early.ts';
import { jobKey, jobSubject } from './job-done.ts';
import type { Desk } from './store.ts';

const props = defineProps<{ desk: Desk; session: string; job: JobView }>();
const emit = defineEmits<{ agent: [name: string] }>();

const target = computed(() => ({ session: props.session, job: props.job.id }));
const key = computed(() => jobKey(target.value));
const offered = computed(() => props.job.can?.done);
// An end asked from here, or one the server says is under way.
const busy = computed(
  () =>
    worksWords(props.desk.state.early[jobSubject(target.value)]) ??
    (offered.value?.underWay ? offered.value.busy : undefined),
);
const missing = computed(() => {
  const list = props.desk.state.jobDone.missing[key.value];
  const holds = list && (list.stamp === undefined || list.stamp === offered.value?.stamp);
  return offered.value && holds ? list.points : undefined;
});

const FINISHED = new Set(['applied', 'done', 'skipped']);
const early = computed(() => props.job.steps?.some((one) => !FINISHED.has(one.state)));

const control = ref<HTMLButtonElement | null>(null);

const list = ref<HTMLElement | null>(null);
// Out of date while the focus is in it.
watch(missing, (points) => {
  if (!points && list.value?.contains(document.activeElement)) control.value?.focus();
});

// The list takes its button along.
function hide(): void {
  control.value?.focus();
  props.desk.jobDone.hide(target.value);
}

function start(): void {
  if (!busy.value) props.desk.jobDone.start(target.value);
}
</script>

<template>
  <div v-if="offered || busy" class="job-done">
    <button
      ref="control"
      type="button"
      class="declare"
      :class="{ early }"
      :title="busy ? undefined : 'Ends this job, after a confirmation'"
      data-testid="job-done"
      :aria-label="`${busy ?? 'Mark job as done'}: ${job.title}`"
      :aria-disabled="busy !== undefined"
      @click="start"
    >
      {{ busy ?? 'Mark job as done…' }}
    </button>
    <div v-if="missing" ref="list" class="missing" role="alert" data-testid="job-missing">
      <p>Not done:</p>
      <ul>
        <li v-for="point in missing" :key="point.text">
          {{ point.text }}
          <button
            v-if="point.agent && job.agents.includes(point.agent)"
            type="button"
            :data-testid="`job-missing-${point.agent}`"
            @click="emit('agent', point.agent)"
          >
            Open {{ point.agent }}
          </button>
        </li>
      </ul>
      <button type="button" data-testid="job-missing-hide" @click="hide">Hide</button>
    </div>
  </div>
</template>

<style scoped>
.job-done {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
button {
  padding: 2px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
  font-size: var(--fs);
}
.declare.early {
  color: var(--muted);
}
button:hover {
  background: var(--hover);
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
button[aria-disabled='true'] {
  border-color: var(--border);
  color: var(--muted);
  cursor: default;
}
.missing {
  align-self: stretch;
  padding: 6px 10px;
  border: 1px solid var(--warning);
  border-radius: 8px;
  font-size: var(--fs-l);
  overflow-wrap: anywhere;
}
.missing p {
  margin: 0;
}
.missing ul {
  margin: 4px 0;
  padding-left: 18px;
  list-style: disc;
}
.missing li {
  margin-bottom: 4px;
}
</style>
