<script setup lang="ts">
import {
  ACCESSES,
  AGENT_MODES,
  DELIVER_LEVELS,
  DELIVER_TARGETS,
  DELIVERABLES,
  KIND_TARGETS,
  parseThen,
  SUPERVISOR_GESTURES,
} from '@rucher/protocol';
import { computed } from 'vue';
import { type KindForm, type KindKey, KIND_KEYS, kindFieldStart } from './draft.ts';

const props = defineProps<{
  form: KindForm;
  // The kind as it resolves now, and the definition each field comes from.
  resolved: Record<string, unknown> | null;
  sources: Record<string, string | null> | null;
}>();
const emit = defineEmits<{ changed: [] }>();

const LABELS: Record<KindKey, string> = {
  abbr: 'Tag',
  mode: 'Mode',
  access: 'Access',
  target: 'Target',
  produces: 'Produces',
  supervisor: 'Supervisor gestures',
  then: 'Then',
  deliver: 'Deliver',
};

function toggle(key: KindKey, on: boolean): void {
  if (on) {
    (props.form as Record<KindKey, unknown>)[key] = kindFieldStart(key, props.resolved ?? {});
  } else {
    delete props.form[key];
  }
  emit('changed');
}

function inherited(key: KindKey): string {
  const value = props.resolved?.[key];
  if (value === undefined) return 'not set';
  const text = Array.isArray(value)
    ? value.join(', ')
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
  const source = props.sources?.[key];
  return source ? `${text} (from ${source})` : text;
}

function toggleIn<T>(values: T[], value: T, on: boolean): void {
  const index = values.indexOf(value);
  if (on && index === -1) values.push(value);
  if (!on && index !== -1) values.splice(index, 1);
}

const thenText = computed({
  get: () => props.form.then?.join('\n') ?? '',
  set: (text: string) => {
    props.form.then = text.split('\n');
  },
});
const badThen = computed(() =>
  (props.form.then ?? []).map((line) => line.trim()).filter((line) => line && !parseThen(line)),
);

const producesShape = computed({
  get: () => {
    const produces = props.form.produces;
    if (!produces?.declared) return 'fixed';
    return produces.all ? 'all' : 'declared';
  },
  set: (shape: string) => {
    const produces = props.form.produces!;
    produces.declared = shape !== 'fixed';
    produces.all = shape === 'all';
  },
});
</script>

<template>
  <div class="fields" data-testid="kind-form">
    <fieldset v-for="key in KIND_KEYS" :key="key" :data-testid="`field-${key}`">
      <legend>
        <label>
          <input
            type="checkbox"
            :checked="form[key] !== undefined"
            :aria-label="`Set ${LABELS[key]} in this file`"
            :data-testid="`set-${key}`"
            @change="toggle(key, ($event.target as HTMLInputElement).checked)"
          />
          {{ LABELS[key] }}
        </label>
      </legend>
      <p v-if="form[key] === undefined" class="inherited" :data-testid="`inherited-${key}`">
        {{ inherited(key) }}
      </p>

      <input
        v-else-if="key === 'abbr'"
        v-model="form.abbr"
        aria-label="Tag"
        data-testid="input-abbr"
        placeholder="2 to 4 letters or digits"
        size="6"
      />

      <select
        v-else-if="key === 'mode'"
        v-model="form.mode"
        aria-label="Mode"
        data-testid="input-mode"
      >
        <option v-for="mode in AGENT_MODES" :key="mode" :value="mode">{{ mode }}</option>
      </select>

      <div v-else-if="key === 'access' && form.access" class="choices">
        <label v-for="access in ACCESSES" :key="access">
          <input
            type="checkbox"
            :checked="form.access.includes(access)"
            :data-testid="`access-${access}`"
            @change="toggleIn(form.access, access, ($event.target as HTMLInputElement).checked)"
          />
          {{ access }}
        </label>
      </div>

      <select
        v-else-if="key === 'target'"
        v-model="form.target"
        aria-label="Target"
        data-testid="input-target"
      >
        <option v-for="target in KIND_TARGETS" :key="target" :value="target">{{ target }}</option>
      </select>

      <div v-else-if="key === 'produces' && form.produces" class="choices">
        <select v-model="producesShape" aria-label="Produces shape" data-testid="produces-shape">
          <option value="fixed">fixed</option>
          <option value="declared">declared by the agent, among</option>
          <option value="all">declared by the agent, any</option>
        </select>
        <template v-if="!form.produces.all">
          <label v-for="deliverable in DELIVERABLES" :key="deliverable">
            <input
              type="checkbox"
              :checked="form.produces.list.includes(deliverable)"
              :data-testid="`produces-${deliverable}`"
              @change="
                toggleIn(
                  form.produces.list,
                  deliverable,
                  ($event.target as HTMLInputElement).checked,
                )
              "
            />
            {{ deliverable }}
          </label>
        </template>
      </div>

      <div v-else-if="key === 'supervisor' && form.supervisor" class="choices">
        <label v-for="gesture in SUPERVISOR_GESTURES" :key="gesture">
          <input
            type="checkbox"
            :checked="form.supervisor.includes(gesture)"
            :data-testid="`supervisor-${gesture}`"
            @change="
              toggleIn(form.supervisor, gesture, ($event.target as HTMLInputElement).checked)
            "
          />
          {{ gesture }}
        </label>
      </div>

      <template v-else-if="key === 'then'">
        <textarea
          v-model="thenText"
          aria-label="Then, one per line"
          data-testid="input-then"
          rows="3"
          placeholder="promote implement&#10;inject"
        />
        <p v-if="badThen.length" class="hint" role="status" data-testid="then-hint">
          Not a then: {{ badThen.join(', ') }}
        </p>
      </template>

      <div v-else-if="key === 'deliver' && form.deliver" class="choices">
        <select v-model="form.deliver.level" aria-label="Deliver level" data-testid="deliver-level">
          <option v-for="level in DELIVER_LEVELS" :key="level" :value="level">{{ level }}</option>
        </select>
        on
        <select
          v-model="form.deliver.target"
          aria-label="Deliver target"
          data-testid="deliver-target"
        >
          <option v-for="target in DELIVER_TARGETS" :key="target" :value="target">
            {{ target }}
          </option>
        </select>
      </div>
    </fieldset>
  </div>
</template>

<style scoped>
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
  gap: 0.5rem;
}
fieldset {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.3rem 0.6rem 0.5rem;
  min-width: 0;
}
legend {
  font-size: 0.85rem;
  padding: 0 0.2rem;
}
.inherited {
  margin: 0.2rem 0 0;
  color: var(--muted);
  font-size: 0.85rem;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem 0.7rem;
}
textarea {
  width: 100%;
  box-sizing: border-box;
  font-family: var(--mono);
}
.hint {
  margin: 0.2rem 0 0;
  color: var(--warning);
  font-size: 0.8rem;
}
</style>
