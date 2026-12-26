<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Markdown from '../chat/Markdown.vue';
import type { Desk } from '../desk/store.ts';
import { createReport } from '../report/store.ts';
import { createRead, onChanged } from './read.ts';

const props = defineProps<{ desk: Desk; session: string; agent: string }>();
const emit = defineEmits<{ plan: [] }>();
const report = createReport(props.desk);
const read = createRead(() => report.load(props.session, props.agent));
const summary = computed(() => read.state.data);
const reading = ref<HTMLElement | null>(null);

const sections = computed(() => {
  const data = summary.value;
  if (!data || data.document) return [];
  const { changes, plan } = data;
  return [
    ['Blocked', data.blocked],
    ['Summary', data.report?.forMain],
    ['Gaps', data.report?.gaps],
    ['Understanding', plan?.document ? undefined : plan?.understanding],
    ['Plan', plan?.document ? undefined : plan?.steps],
    ['Verdict', data.findings?.verdict],
    ['Done', changes?.done],
    ['Deviations', changes?.deviations],
    ['Risks', changes?.risks],
    ['Excerpt', data.excerpt],
  ].flatMap(([title, lines]) =>
    Array.isArray(lines) && lines.length > 0
      ? [{ title: title as string, text: lines.join('\n') }]
      : [],
  );
});

const stop = onChanged(props.desk, () => void read.load());
onMounted(() => {
  reading.value?.focus();
  void read.load();
});
onBeforeUnmount(stop);

function keydown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  if (event.key.toLowerCase() === 'e' && summary.value?.plan) {
    event.preventDefault();
    emit('plan');
  }
}

const head = computed(() => ({ hint: summary.value?.plan ? 'E for the plan · ' : '' }));

defineExpose({ keydown, focus: () => reading.value?.focus(), head });
</script>

<template>
  <div class="view" data-testid="report-view">
    <p v-if="read.state.error" class="error" role="alert" data-testid="report-error">
      {{ read.state.error }}
    </p>
    <div ref="reading" class="reading" tabindex="-1">
      <p v-if="!read.state.loaded">Loading…</p>
      <p v-else-if="!summary && !read.state.error" data-testid="report-none">No report.</p>
      <template v-if="summary">
        <p v-if="summary.agent.compactionsText" class="who" data-testid="report-compactions">
          {{ summary.agent.compactionsText }}
        </p>
        <p class="who">
          [{{ summary.agent.abbr }}] {{ summary.agent.action }}
          <template v-if="summary.agent.runTag"
            >· {{ summary.agent.runLabel ?? summary.agent.runTag }}</template
          >
        </p>
        <p v-if="summary.step">
          {{
            summary.step.run.job
              ? `Job ${summary.step.run.id}`
              : `Workflow ${summary.step.run.name} (run ${summary.step.run.id})`
          }}: step {{ summary.step.index + 1 }}/{{ summary.step.run.steps.length }}
        </p>
        <p v-if="summary.agent.blockedCause">Blocked: {{ summary.agent.blockedCause }}</p>
        <template v-for="section in sections" :key="section.title">
          <h3>{{ section.title }}</h3>
          <pre>{{ section.text }}</pre>
        </template>
        <Markdown
          v-if="summary.document ?? summary.plan?.document"
          :text="(summary.document ?? summary.plan?.document)!"
        />
        <p v-if="summary.questions">
          Questions: {{ summary.questions.open }} open of {{ summary.questions.total }}
        </p>
        <p v-if="summary.findings">
          {{ summary.findings.pending.blocking }} blocking ·
          {{ summary.findings.pending.to_fix }} to fix ·
          {{ summary.findings.pending.suggestion }} suggestions
        </p>
        <p v-if="summary.changes?.nothingToApply">{{ summary.changes.nothingToApply }}</p>
        <p v-if="summary.changes?.commitMessage.length">
          Commit message: <code>{{ summary.changes.commitMessage[0] }}</code>
        </p>
        <p v-if="summary.recommendedThen">
          Recommended next: {{ summary.recommendedThen.then }} ({{
            summary.recommendedThen.reason
          }})
        </p>
        <p class="path">{{ summary.reportPath }}</p>
      </template>
    </div>
  </div>
</template>

<style scoped src="./view.css"></style>
<style scoped>
.who,
.path {
  color: var(--muted);
  font-family: var(--mono);
  font-size: var(--fs);
}
pre {
  font-family: var(--sans);
  font-size: inherit;
}
/* A long report lays out only what is near the view. */
.reading :deep(.markdown > *) {
  content-visibility: auto;
  contain-intrinsic-size: auto 3rem;
}
</style>
