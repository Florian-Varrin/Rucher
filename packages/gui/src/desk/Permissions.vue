<script setup lang="ts">
import type { PermissionView } from '@rucher/protocol';
import { computed } from 'vue';
import { earlyWords, hasLeft } from './early.ts';
import type { Desk } from './store.ts';

const props = defineProps<{
  desk: Desk;
  session: string;
  permissions: readonly PermissionView[];
  // Given before any job: the next one takes them.
  waiting?: boolean;
}>();
const emit = defineEmits<{ failed: [message: string] }>();

const subject = (id: number): string => `${props.session}/grant:${id}`;
const shown = computed(() =>
  props.permissions
    .filter((one) => !hasLeft(props.desk.state.early, subject(one.id)))
    .map((one) => {
      const early = props.desk.state.early?.[subject(one.id)];
      return { ...one, said: earlyWords(early), checking: early?.checking };
    }),
);

async function cancel(id: number): Promise<void> {
  if (props.desk.state.early?.[subject(id)]?.effect) return;
  try {
    await props.desk.cancelPermission(props.session, id);
  } catch (error) {
    emit('failed', (error as Error).message);
  }
}
</script>

<template>
  <ul class="permissions" :class="{ waiting }">
    <li v-for="one in shown" :key="one.id" :data-testid="`permission-${one.id}`">
      <p>
        May {{ one.acts.join(' and ') }} without asking,
        {{ waiting ? 'in the next job' : 'until this job ends' }}: <q>{{ one.words }}</q>
        <span v-if="one.said" class="said" data-testid="permission-said">{{ one.said }}</span>
      </p>
      <button
        type="button"
        :aria-label="`Cancel the permission to ${one.acts.join(' and ')}`"
        :aria-disabled="one.checking === true"
        @click="cancel(one.id)"
      >
        Cancel
      </button>
    </li>
  </ul>
</template>

<style scoped>
ul {
  list-style: none;
}
.permissions.waiting {
  padding: 0 10px;
}
li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--fs-l);
}
p {
  flex: 1;
  margin: 0;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.said {
  display: block;
}
button {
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
