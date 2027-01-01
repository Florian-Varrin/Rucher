<script setup lang="ts">
import type { Effort, HarnessId } from '@rucher/protocol';
import { computed, watch } from 'vue';
import type { Desk, SessionRun } from '../desk/store.ts';
import Select from '../ui/Select.vue';
import { followChoices, withRun } from './session-choices.ts';

const props = defineProps<{ desk: Desk; workspace: string; disabled: boolean }>();
const run = defineModel<SessionRun>({ required: true });
// The session cannot be created as picked, or not yet.
const held = defineModel<boolean>('held');

const { choices, pending } = followChoices(props.desk, () => props.workspace, run);
const refused = computed(() => choices.value?.harnesses.filter((one) => one.unavailable) ?? []);
const reason = computed(
  () => refused.value.find((one) => one.id === choices.value?.harness)?.unavailable,
);
watch(
  () => pending.value || reason.value !== undefined,
  (value) => (held.value = value),
  { immediate: true },
);
// Kept in the list while the server has not read the harness's models.
const models = computed(() => {
  const offered = choices.value?.models ?? [];
  const { model } = run.value;
  return model && !offered.some((one) => one.id === model)
    ? [{ id: model, label: model }, ...offered]
    : offered;
});

function set(patch: {
  harness?: HarnessId | undefined;
  model?: string | undefined;
  effort?: Effort | undefined;
}): void {
  run.value = withRun(run.value, patch);
}

const harnessOptions = computed(() => [
  {
    value: '',
    label: `default${run.value.harness ? '' : ` (${choices.value?.harness})`}`,
    disabled: !run.value.harness && reason.value !== undefined,
  },
  ...(choices.value?.harnesses ?? []).map((one) => ({
    value: one.id,
    label: one.id,
    disabled: one.unavailable !== undefined,
  })),
]);
const modelOptions = computed(() => {
  const held = run.value.model ? undefined : choices.value?.model;
  return [
    { value: '', label: `default${held ? ` (${held})` : ''}` },
    ...models.value.map((one) => ({ value: one.id, label: one.label ?? one.id })),
  ];
});
const effortOptions = computed(() => {
  const held = run.value.effort ? undefined : choices.value?.effort;
  return [
    { value: '', label: `default${held ? ` (${held})` : ''}` },
    ...(choices.value?.efforts ?? []).map((effort) => ({ value: effort, label: effort })),
  ];
});
</script>

<template>
  <div v-if="choices" class="run">
    <label>
      <span>Harness</span>
      <Select
        :value="run.harness ?? ''"
        :options="harnessOptions"
        :disabled="disabled"
        data-testid="new-session-harness"
        @change="set({ harness: ($event || undefined) as HarnessId | undefined })"
      />
    </label>
    <p
      v-for="harness in refused"
      :key="harness.id"
      class="why"
      data-testid="new-session-harness-refused"
    >
      no {{ harness.id }}: {{ harness.unavailable }}
    </p>
    <label>
      <span>Model</span>
      <Select
        :value="run.model ?? ''"
        :options="modelOptions"
        :disabled="disabled"
        data-testid="new-session-model"
        @change="set({ model: $event || undefined })"
      />
    </label>
    <label>
      <span>Effort</span>
      <Select
        :value="run.effort ?? ''"
        :options="effortOptions"
        :disabled="disabled"
        data-testid="new-session-effort"
        @change="set({ effort: ($event || undefined) as Effort | undefined })"
      />
    </label>
  </div>
</template>

<style scoped>
.run {
  display: flex;
  flex: 1 0 100%;
  flex-direction: column;
  min-width: 0;
  gap: 4px;
  padding-bottom: 4px;
}
label {
  display: flex;
  align-items: center;
  gap: 8px;
}
label > span {
  width: 56px;
  flex: none;
  color: var(--muted);
}
.select {
  flex: 1;
  min-width: 0;
  width: 0;
  height: 32px;
  box-sizing: border-box;
  border-radius: 8px;
}
.why {
  margin: 0;
  color: var(--muted);
  font-size: var(--fs-s);
}
</style>
