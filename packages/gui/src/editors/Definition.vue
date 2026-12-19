<script setup lang="ts">
import {
  DEFINITION_LAYERS,
  DEFINITION_NAME,
  type KindDefinition,
  type WorkflowDefinition,
} from '@rucher/protocol';
import { computed, ref, watch } from 'vue';
import type { EditableLayer } from './draft.ts';
import KindForm from './KindForm.vue';
import type { Editors } from './store.ts';
import WorkflowForm from './WorkflowForm.vue';

const props = defineProps<{ editors: Editors }>();
const state = props.editors.state;

const noun = computed(() => (state.category === 'kinds' ? 'kind' : 'workflow'));
const shownKind = computed(() =>
  state.shown && 'kind' in state.shown ? (state.shown.kind as KindDefinition) : null,
);
const shownWorkflow = computed(() =>
  state.shown && 'workflow' in state.shown ? (state.shown.workflow as WorkflowDefinition) : null,
);
const sources = computed(() =>
  state.shown && 'sources' in state.shown ? state.shown.sources : null,
);
const layer = computed(() => state.shown?.chain[0]?.layer ?? state.draft?.layer ?? null);
const layers = computed<EditableLayer[]>(() =>
  state.workspace ? ['user', 'workspace'] : ['user'],
);
const names = computed(() => state.rows.map((row) => row.name));

// Personalize: the masking version in a layer above, or a copy under another name in any.
const copy = ref(false);
const copyName = ref('');
const customizeLayer = ref<EditableLayer>('user');
const maskLayers = computed(() =>
  layers.value.filter(
    (candidate) =>
      layer.value && DEFINITION_LAYERS.indexOf(candidate) > DEFINITION_LAYERS.indexOf(layer.value),
  ),
);
const customizeLayers = computed(() => (copy.value ? layers.value : maskLayers.value));
watch(
  [() => state.shown, maskLayers],
  () => {
    copy.value = maskLayers.value.length === 0;
    copyName.value = '';
  },
  { immediate: true },
);
watch(
  customizeLayers,
  (options) => {
    if (!options.includes(customizeLayer.value)) customizeLayer.value = options.at(-1) ?? 'user';
  },
  { immediate: true },
);
const copyNameValid = computed(
  () => DEFINITION_NAME.test(copyName.value) && copyName.value !== state.selected,
);

function customize(): void {
  void props.editors.customize(customizeLayer.value, copy.value ? copyName.value : undefined);
}

const nameValid = computed(() => DEFINITION_NAME.test(state.draft?.name ?? ''));

function changed(): void {
  props.editors.changed();
}

function fieldText(value: unknown): string {
  if (value === undefined) return '—';
  if (Array.isArray(value)) return value.join(', ');
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

const KIND_ROWS = ['abbr', 'mode', 'access', 'target', 'produces', 'supervisor', 'then'] as const;
</script>

<template>
  <section
    class="definition"
    data-testid="definition"
    :aria-label="`${noun} ${state.selected ?? 'draft'}`"
  >
    <header v-if="state.selected || state.draft">
      <h3 data-testid="definition-name">
        {{ state.draft?.isNew ? `New ${noun}` : state.selected }}
      </h3>
      <span v-if="layer" class="layer" :data-layer="layer" data-testid="definition-layer">
        {{ layer }}
      </span>
      <code v-if="state.shown?.path" class="path" data-testid="definition-path">
        {{ state.shown.path }}
      </code>
    </header>

    <ol
      v-if="state.shown && state.shown.chain.length > 1"
      class="chain"
      aria-label="Extends chain"
      data-testid="chain"
    >
      <li v-for="(link, index) in state.shown.chain" :key="index">
        {{ link.name }} <span class="layer" :data-layer="link.layer">{{ link.layer }}</span>
        <code v-if="link.path" class="path">{{ link.path }}</code>
      </li>
    </ol>

    <p v-if="state.notice" class="notice" role="status" data-testid="notice">{{ state.notice }}</p>

    <label v-if="state.raw != null && !state.draft" class="body-label">
      File
      <textarea v-model="state.raw" rows="16" data-testid="definition-raw" @input="changed" />
    </label>
    <div v-if="state.raw != null && !state.draft" class="actions">
      <button type="button" data-testid="draft-save" :disabled="state.busy" @click="editors.save()">
        Save
      </button>
      <button
        type="button"
        data-testid="draft-delete"
        :disabled="state.busy"
        @click="editors.remove()"
      >
        Delete
      </button>
    </div>

    <!-- Read-only: a built-in. -->
    <template v-if="state.shown && state.shown.valid !== false && !state.draft">
      <dl v-if="shownKind" class="resolved" data-testid="resolved">
        <template v-for="key in KIND_ROWS" :key="key">
          <dt>{{ key }}</dt>
          <dd>{{ fieldText(shownKind[key]) }}</dd>
        </template>
      </dl>
      <ol v-if="shownWorkflow" class="resolved-steps" data-testid="resolved">
        <li v-for="(step, index) in shownWorkflow.steps" :key="index">
          {{ step.via ? `${step.via} ${step.kind}` : step.kind }}
          <span v-if="step.then" class="muted">then {{ step.then }}</span>
          <span v-if="step.loop" class="muted">loop back {{ step.loop.back }}</span>
        </li>
      </ol>
      <h4>{{ state.category === 'kinds' ? 'Contract' : 'Notes' }}</h4>
      <pre class="body" data-testid="resolved-body">{{
        shownKind?.contract ?? shownWorkflow?.notes ?? ''
      }}</pre>
    </template>

    <!-- Editable: a user or workspace file, or a new one. -->
    <form
      v-if="state.draft"
      class="draft"
      data-testid="draft"
      @input="changed"
      @change="changed"
      @submit.prevent="editors.save()"
    >
      <div class="identity">
        <label>
          Name
          <input
            v-model="state.draft.name"
            :readonly="!state.draft.isNew"
            data-testid="draft-name"
            :aria-invalid="state.draft.name !== '' && !nameValid"
            required
          />
        </label>
        <label>
          Layer
          <select
            v-model="state.draft.layer"
            :disabled="!state.draft.isNew"
            data-testid="draft-layer"
          >
            <option v-for="option in layers" :key="option" :value="option">{{ option }}</option>
          </select>
        </label>
        <label>
          Extends
          <input
            v-model="state.draft.extends"
            list="editor-names"
            data-testid="draft-extends"
            placeholder="(none)"
          />
          <datalist id="editor-names">
            <option v-for="name in names" :key="name" :value="name" />
          </datalist>
        </label>
      </div>

      <KindForm
        v-if="state.draft.category === 'kinds'"
        :form="state.draft.kind"
        :resolved="shownKind"
        :sources="sources"
        @changed="changed"
      />
      <WorkflowForm
        v-else
        :form="state.draft.workflow"
        :kinds="state.kindNames"
        :resolved="shownWorkflow?.steps ?? null"
        :extending="state.draft.extends.trim() !== ''"
        @changed="changed"
      />

      <label class="body-label">
        {{ state.category === 'kinds' ? 'Contract (markdown)' : 'Notes (markdown)' }}
        <textarea
          v-model="state.draft.body"
          rows="10"
          data-testid="draft-body"
          :placeholder="state.draft.extends ? 'empty: the base\'s' : ''"
        />
      </label>

      <div class="actions">
        <button
          type="button"
          data-testid="draft-check"
          :disabled="state.busy || !nameValid"
          @click="editors.check()"
        >
          Check
        </button>
        <button type="submit" data-testid="draft-save" :disabled="state.busy || !nameValid">
          Save
        </button>
        <button
          v-if="!state.draft.isNew"
          type="button"
          data-testid="draft-delete"
          :disabled="state.busy"
          @click="editors.remove()"
        >
          Delete
        </button>
        <span v-if="state.problems?.length === 0" class="ok" role="status" data-testid="check-ok">
          No problem
        </span>
      </div>
    </form>

    <section
      v-if="state.problems?.length"
      class="problems"
      role="alert"
      aria-label="Problems"
      data-testid="problems"
    >
      <h4>Problems</h4>
      <ul>
        <li v-for="(problem, index) in state.problems" :key="index">
          <code v-if="problem.path">{{ problem.path }}</code>
          <span v-else>{{ problem.layer }} {{ problem.name }}</span
          >:
          {{ problem.message }}
        </li>
      </ul>
    </section>

    <!-- Offered on any definition: masked from a layer above, or copied. -->
    <details v-if="state.shown" :open="!state.draft" class="customize-box">
      <summary data-testid="customize-toggle">Personalize</summary>
      <form
        class="customize"
        data-testid="customize"
        aria-label="Personalize"
        @submit.prevent="customize"
      >
        <label>
          <input
            v-model="copy"
            type="checkbox"
            data-testid="customize-copy"
            :disabled="maskLayers.length === 0"
          />
          copy under another name
        </label>
        <input
          v-if="copy"
          v-model="copyName"
          aria-label="Name of the copy"
          data-testid="customize-name"
          placeholder="new-name"
          :aria-invalid="copyName !== '' && !copyNameValid"
        />
        <label>
          in
          <select
            v-model="customizeLayer"
            aria-label="Personalize in layer"
            data-testid="customize-layer"
          >
            <option v-for="option in customizeLayers" :key="option" :value="option">
              {{ option }}
            </option>
          </select>
        </label>
        <button
          type="submit"
          data-testid="customize-submit"
          :disabled="state.busy || (copy && !copyNameValid)"
        >
          Personalize
        </button>
        <span class="muted">
          {{
            copy
              ? 'every field set, extending its built-in root'
              : `extends: ${state.selected}, only what changes is written`
          }}
        </span>
      </form>
    </details>

    <button
      v-if="
        state.shown &&
        state.shown.valid === false &&
        layer &&
        layer !== 'built-in' &&
        !state.draft &&
        state.raw == null
      "
      type="button"
      data-testid="definition-delete"
      :disabled="state.busy"
      @click="editors.remove()"
    >
      Delete
    </button>

    <p v-if="!state.selected && !state.draft" class="muted empty">
      Pick a {{ noun }}, or create one.
    </p>
  </section>
</template>

<style scoped>
.definition {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.8rem 1rem;
  overflow-y: auto;
  min-width: 0;
}
header {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.6rem;
}
h3 {
  margin: 0;
  font-size: 1.05rem;
}
h4 {
  margin: 0.4rem 0 0;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.layer {
  font-size: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0 0.3rem;
  color: var(--muted);
}
.layer[data-layer='user'] {
  border-color: var(--accent);
  color: var(--accent);
}
.layer[data-layer='workspace'] {
  border-color: var(--warning);
  color: var(--warning);
}
.path {
  font-size: 0.8rem;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.chain {
  margin: 0;
  padding-left: 1.2rem;
  font-size: 0.85rem;
}
.resolved {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 0.2rem 1rem;
  margin: 0;
}
dt {
  color: var(--muted);
}
dd {
  margin: 0;
  font-family: var(--mono);
  font-size: 0.85rem;
}
.body {
  margin: 0;
  padding: 0.6rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  white-space: pre-wrap;
  font-family: var(--mono);
  font-size: 0.85rem;
}
.customize,
.identity,
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.8rem;
}
.customize-box {
  padding: 0.5rem 0.6rem;
  border: 1px dashed var(--border);
  border-radius: 6px;
}
.draft {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.body-label {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
textarea {
  font-family: var(--mono);
  font-size: 0.85rem;
}
.muted {
  color: var(--muted);
  font-size: 0.85rem;
}
.notice,
.ok {
  margin: 0;
  color: green;
  font-size: 0.85rem;
}
.problems {
  border: 1px solid var(--danger);
  border-radius: 6px;
  padding: 0.3rem 0.6rem;
}
.problems ul {
  margin: 0.2rem 0;
  padding-left: 1rem;
  color: var(--danger);
}
[aria-invalid='true'] {
  outline: 1px solid var(--danger);
}
.empty {
  margin: 2rem 0;
}
</style>
