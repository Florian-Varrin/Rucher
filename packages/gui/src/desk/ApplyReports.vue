<script setup lang="ts">
import { computed } from 'vue';
import { rowGone } from './applies.ts';
import { worksWords } from './early.ts';
import type { Hold } from './hold.ts';
import type { Desk } from './store.ts';

const props = defineProps<{ desk: Desk; session: string; hold: Hold }>();
// The focused button left with its report.
const emit = defineEmits<{ lost: [] }>();

const reports = computed(() => props.desk.state.applies.reports[props.session] ?? []);

// A push goes on after its row has left the list.
const underWay = computed(() =>
  Object.entries(props.desk.state.applies.pending).flatMap(([subject, one]) => {
    const words = worksWords(props.desk.state.early[subject]);
    if (!words || one.session !== props.session) return [];
    return rowGone(props.desk.state.applies, one) ? [{ subject, title: one.title, words }] : [];
  }),
);

function dismiss(key: string, event: MouseEvent): void {
  if (!props.hold.accept(event)) return;
  const focused = document.activeElement === event.currentTarget;
  props.desk.applies.dismiss(props.session, key);
  // Not on another report: a second Enter would dismiss it unread.
  if (focused) emit('lost');
}
</script>

<template>
  <div class="reports" role="status">
    <div v-for="one in underWay" :key="one.subject" class="report" data-testid="apply-under-way">
      <p>{{ one.title }}: {{ one.words }}</p>
    </div>
    <div v-for="report in reports" :key="report.key" class="report" data-testid="apply-report">
      <p class="title">{{ report.title }}</p>
      <p v-for="(line, at) in report.lines" :key="at">{{ line }}</p>
      <button
        type="button"
        :aria-label="`Dismiss: ${report.title}`"
        @click="dismiss(report.key, $event)"
      >
        Dismiss
      </button>
    </div>
  </div>
</template>

<style scoped>
/* Last in the panel and stuck to its foot: showing one moves no row. */
.reports {
  position: sticky;
  bottom: -24px;
  max-height: 40%;
  overflow-y: auto;
  background: var(--panel);
}
.report {
  padding: 8px 10px;
  border-top: 1px solid var(--border-strong);
}
p {
  margin: 0;
  overflow-wrap: anywhere;
}
.title {
  font-weight: 500;
  color: var(--warning);
}
button {
  margin-top: 4px;
  padding: 2px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
  font-size: var(--fs);
}
button:hover {
  background: var(--hover);
}
button:focus-visible {
  outline: 2px solid var(--focus);
}
</style>
