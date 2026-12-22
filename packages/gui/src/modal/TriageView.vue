<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { Desk } from '../desk/store.ts';
import { createRead, onChanged, readFindings } from './read.ts';

const props = defineProps<{ desk: Desk; session: string; agent: string }>();
const read = createRead(() => readFindings(props.desk, props.session, props.agent));
const reading = ref<HTMLElement | null>(null);

const stop = onChanged(props.desk, () => void read.load());
onMounted(() => {
  reading.value?.focus();
  void read.load();
});
onBeforeUnmount(stop);

defineExpose({ focus: () => reading.value?.focus() });
</script>

<template>
  <div class="view" data-testid="triage-view">
    <p v-if="read.state.error" class="error" role="alert">{{ read.state.error }}</p>
    <div ref="reading" class="reading" tabindex="-1">
      <p v-if="!read.state.loaded">Loading…</p>
      <ol v-if="read.state.data">
        <li v-for="finding in read.state.data.findings" :key="finding.n" data-testid="finding">
          <p class="head">
            <span :class="finding.severity">{{ finding.severity.replace('_', ' ') }}</span>
            {{ finding.n }}/{{ finding.total }}
            <template v-if="finding.decision"> · {{ finding.decision }}</template>
            <template v-if="read.state.data.discussing.includes(finding.n)"> · discussing</template>
          </p>
          <p v-if="finding.location" class="location">{{ finding.location }}</p>
          <p class="text">{{ finding.text }}</p>
          <p v-if="finding.fix" class="fix">Proposed fix: {{ finding.fix }}</p>
          <p v-if="finding.reason" class="fix">Reason: {{ finding.reason }}</p>
        </li>
      </ol>
    </div>
    <footer><p class="keys">Esc close · decided in the thread</p></footer>
  </div>
</template>

<style scoped src="./view.css"></style>
<style scoped>
ol {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
li {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.head,
.fix {
  color: var(--muted);
}
.head .blocking {
  color: var(--danger);
}
.location {
  font-family: var(--mono);
  color: var(--fg-2);
}
.text {
  white-space: pre-wrap;
}
</style>
