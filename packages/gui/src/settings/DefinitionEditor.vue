<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { LEVEL_WORDS, LEVELS } from '@rucher/protocol';
import type { Settings } from './store.ts';
import Select from '../ui/Select.vue';

const props = defineProps<{ settings: Settings }>();
const state = props.settings.state;
const body = ref('');
const raw = ref('');

const shown = computed(() => (state.category === 'presets' ? state.preset : state.kind));
const ready = computed(() => props.settings.shownReady());
const file = computed(() => shown.value?.file ?? null);
const chain = computed(() => shown.value?.chain ?? []);
const own = computed(() => props.settings.editable());
const layered = computed(() => Boolean(own.value && chain.value.length > 1));
const masks = computed(() => layered.value && chain.value[1]!.name === chain.value[0]!.name);
const below = computed(() => chain.value[1]?.layer ?? 'built-in');
const pageLayer = computed(() => (state.page ? 'workspace' : 'user'));
const canCustomize = computed(
  () =>
    !props.settings.locked() &&
    Boolean(chain.value[0]?.layer) &&
    chain.value[0]?.layer !== pageLayer.value,
);
const name = computed(() => {
  const id = state.selected ?? '';
  return state.category === 'presets' ? `/${id}` : id;
});
const prompt = computed(() => {
  if (state.definitionDraft) return state.definitionDraft.body;
  if (state.category === 'presets') return state.preset?.preset?.text ?? file.value?.body ?? '';
  return state.kind?.kind?.contract ?? file.value?.body ?? '';
});
const rawText = computed(() => state.definitionDraft?.raw ?? shown.value?.raw ?? '');
const invalid = computed(() => shown.value?.valid === false);
const originalChanged = computed(() => own.value && shown.value?.originalChanged === true);
const differences = computed(() => shown.value?.differences ?? null);
const renameTo = ref('');

watch(
  () => [state.selected, prompt.value, shown.value?.raw, state.definitionDraft?.raw] as const,
  () => {
    body.value = prompt.value;
    raw.value = state.definitionDraft?.raw ?? shown.value?.raw ?? '';
  },
  { immediate: true },
);

watch(
  () => state.selected,
  () => {
    renameTo.value = state.selected ?? '';
  },
  { immediate: true },
);

const stateLine = computed(() => {
  if (masks.value) {
    const page = state.page ?? 'Global';
    return `Your version of the ${layerWord(below.value)} one, on the ${page} page.`;
  }
  if (own.value) return shown.value?.path ?? '';
  const top = chain.value[0]?.layer;
  if (top === 'built-in') {
    return state.category === 'agents'
      ? 'Built-in. Choose what it runs on here, customize it to change the rest.'
      : 'Built-in, read-only. Customize it to make your version.';
  }
  return 'Comes from Global, read-only on this page.';
});

const customizeLabel = computed(() => (state.page ? `Customize for ${state.page}` : 'Customize'));
const deleteLabel = computed(() =>
  masks.value ? `Go back to ${layerWord(below.value)}` : 'Delete',
);
const follow = computed(() => {
  if (!layered.value || !file.value) return '';
  return file.value.body
    ? 'This is your text. Updates of Rucher no longer change it.'
    : 'Not changed, so not copied in your file: it follows the updates of Rucher.';
});

function loadField(unset: string, resolved: number | null | undefined) {
  return {
    key: 'level',
    label: 'Load',
    kind: 'select' as const,
    options: [
      { value: '', label: unset },
      ...LEVELS.map((level) => ({ value: String(level), label: LEVEL_WORDS[level] })),
    ],
    value: text(fieldOf('level') ?? resolved),
  };
}

const kindFields = computed(() => {
  const kind = state.kind?.kind;
  const from = file.value?.extends;
  const inherited = from ? `From ${from}` : '';
  return [
    ...(from && from !== state.selected
      ? [
          {
            key: 'extends',
            label: 'Starts from',
            kind: 'select' as const,
            options: typeNames().map((item) => ({ value: item, label: item })),
            value: from,
          },
        ]
      : []),
    {
      key: 'abbr',
      label: 'Abbr',
      kind: 'text' as const,
      options: [] as { value: string; label: string }[],
      value: text(state.definitionDraft?.fields.abbr ?? file.value?.fields.abbr ?? kind?.abbr),
    },
    {
      key: 'mode',
      label: 'Start',
      kind: 'select' as const,
      options: emptyFirst(inherited, [
        { value: 'fork', label: 'Fork' },
        { value: 'cold', label: 'Cold' },
      ]),
      value: text(fieldOf('mode') ?? (from ? '' : kind?.mode)),
    },
    loadField(inherited || 'From its access', from ? undefined : kind?.level),
    {
      key: 'access',
      label: 'Access',
      kind: 'select' as const,
      options: emptyFirst(inherited, [
        { value: 'read-only', label: 'Read-only' },
        { value: 'isolated', label: 'Isolated copy' },
      ]),
      value: accessValue(fieldOf('access') ?? (from ? '' : kind?.access)),
    },
    {
      key: 'target',
      label: 'Works on another agent',
      kind: 'select' as const,
      options: emptyFirst(inherited, [
        { value: 'required', label: 'Yes' },
        { value: 'none', label: 'No' },
      ]),
      value: text(fieldOf('target') ?? (from ? '' : kind?.target)),
    },
    {
      key: 'produces',
      label: 'Delivers',
      kind: 'text' as const,
      options: [] as { value: string; label: string }[],
      value: producesText(fieldOf('produces') ?? kind?.produces),
    },
    {
      key: 'supervisor',
      label: 'You are asked to',
      kind: 'text' as const,
      options: [] as { value: string; label: string }[],
      value: text(fieldOf('supervisor') ?? kind?.supervisor),
    },
    {
      key: 'then',
      label: 'What can follow, default first',
      kind: 'text' as const,
      options: [] as { value: string; label: string }[],
      value: text(fieldOf('then') ?? kind?.then),
    },
  ];
});

const presetFields = computed(() => {
  const preset = state.preset?.preset;
  const choices = state.preset?.choices;
  const run = runOf(fieldOf('run') ?? preset?.run);
  const harness = choices?.harnesses.find((item) => item.id === run.harness);
  return [
    {
      key: 'kind',
      label: 'Type',
      kind: 'select' as const,
      options: typeNames().map((item) => ({ value: item, label: item })),
      value: text(fieldOf('kind') ?? preset?.kind),
    },
    {
      key: 'harness',
      label: 'Harness',
      kind: 'select' as const,
      options: [
        { value: '', label: choices?.empty.harness ?? 'Default' },
        ...(choices?.harnesses ?? []).map((item) => ({
          value: item.id,
          label: item.off ? `${item.label} (off)` : item.label,
          disabled: item.off,
        })),
      ],
      value: run.harness ?? '',
    },
    {
      key: 'model',
      label: 'Model',
      kind: 'select' as const,
      options: [
        { value: '', label: choices?.empty.model ?? 'Default' },
        ...(harness?.models ?? []).map((item) => ({ value: item.id, label: item.label })),
      ],
      value: run.model ?? '',
    },
    {
      key: 'effort',
      label: 'Effort',
      kind: 'select' as const,
      options: [
        { value: '', label: choices?.empty.effort ?? 'Default' },
        ...(
          harness?.models.find((item) => item.id === run.model)?.efforts ??
          harness?.models[0]?.efforts ??
          []
        ).map((item) => ({ value: item, label: item })),
      ],
      value: run.effort ?? '',
    },
    {
      key: 'mode',
      label: 'Start',
      kind: 'select' as const,
      options: [
        { value: '', label: choices?.empty.start ?? 'From the type' },
        ...(choices?.starts ?? []),
      ],
      value: text(fieldOf('mode') ?? ''),
    },
    loadField('From the type', preset?.level),
  ];
});

const fields = computed(() =>
  state.category === 'presets' ? presetFields.value : kindFields.value,
);

function layerWord(layer: string): string {
  if (layer === 'built-in') return 'built-in';
  if (layer === 'user') return 'global';
  return layer;
}

function typeNames(): string[] {
  return state.kinds.map((item) => item.id);
}

function emptyFirst(inherited: string, options: { value: string; label: string }[]) {
  return inherited ? [{ value: '', label: inherited }, ...options] : options;
}

function fieldOf(key: string): unknown {
  if (state.definitionDraft && key in state.definitionDraft.fields)
    return state.definitionDraft.fields[key];
  return file.value?.fields[key];
}

function text(value: unknown): string {
  if (Array.isArray(value)) return value.join(', ');
  if (value == null) return '';
  return String(value);
}

function accessValue(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? '');
  return text(value);
}

function producesText(value: unknown): string {
  if (value && typeof value === 'object' && 'declared' in value) {
    const declared = (value as { declared: unknown }).declared;
    return declared === 'all' ? 'declared by the agent' : `declared: ${text(declared)}`;
  }
  return text(value);
}

function runOf(value: unknown): { harness?: string; model?: string; effort?: string } {
  return value && typeof value === 'object'
    ? (value as { harness?: string; model?: string; effort?: string })
    : {};
}

function changed(key: string): boolean {
  if (!layered.value || !file.value) return false;
  if (key === 'harness' || key === 'model' || key === 'effort')
    return file.value.fields.run !== undefined;
  if (key === 'extends') return false;
  return file.value.fields[key] !== undefined;
}

function parseKind(key: string, value: string): unknown {
  if (key === 'produces') {
    if (value === 'declared by the agent') return { declared: 'all' };
    if (value.startsWith('declared:')) {
      const declared = value
        .slice('declared:'.length)
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      return { declared };
    }
  }
  if (key === 'produces' || key === 'supervisor' || key === 'then') {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return value;
}

async function changeField(key: string, value: string): Promise<void> {
  if (!own.value) return;
  if (key === 'extends') {
    const fields = { ...(state.definitionDraft?.fields ?? file.value?.fields) };
    const bodyNow = state.definitionDraft?.body ?? file.value?.body ?? '';
    await props.settings.saveKind(fields, bodyNow, value || null);
    return;
  }
  if (state.category === 'presets' && (key === 'harness' || key === 'model' || key === 'effort')) {
    const run = { ...runOf(fieldOf('run') ?? state.preset?.preset?.run) };
    if (value) run[key] = value;
    else delete run[key];
    if (key === 'harness') {
      delete run.model;
      delete run.effort;
    }
    await props.settings.setField('run', Object.keys(run).length ? run : undefined);
    return;
  }
  if (key === 'level') {
    await props.settings.setField(key, value && Number(value));
    return;
  }
  await props.settings.setField(key, state.category === 'presets' ? value : parseKind(key, value));
}

function typedBody(value: string): void {
  body.value = value;
  props.settings.noteBody(value);
}

function typedRaw(value: string): void {
  raw.value = value;
  props.settings.noteRaw(value);
}

async function saveBody(): Promise<void> {
  if (!own.value) return;
  await props.settings.setBody(state.definitionDraft?.body ?? prompt.value);
}

async function saveRaw(): Promise<void> {
  if (!own.value) return;
  await props.settings.saveRaw(state.definitionDraft?.raw ?? rawText.value);
}

async function rename(value = renameTo.value): Promise<void> {
  const next = value.trim();
  if (!own.value || !next || next === state.selected) return;
  await props.settings.rename(next);
}

function diffLines(): { text: string; add: boolean }[] {
  const before = (differences.value?.before ?? '').split('\n');
  const after = (differences.value?.after ?? '').split('\n');
  return [
    ...before
      .filter((line) => !after.includes(line))
      .map((line) => ({ text: `− ${line}`, add: false })),
    ...after
      .filter((line) => !before.includes(line))
      .map((line) => ({ text: `+ ${line}`, add: true })),
  ];
}
</script>

<template>
  <div v-if="shown && ready" class="editor" data-testid="settings-editor">
    <div class="head">
      <div>
        <div class="name">{{ name }}</div>
        <div class="state">{{ stateLine }}</div>
        <input
          v-if="own && !masks"
          v-model="renameTo"
          class="rename"
          aria-label="Name"
          data-testid="settings-rename"
          @change="rename(($event.target as HTMLInputElement).value)"
        />
      </div>
      <button
        v-if="canCustomize"
        type="button"
        class="primary"
        data-testid="settings-customize"
        @click="settings.customize()"
      >
        {{ customizeLabel }}
      </button>
      <button
        v-if="own"
        type="button"
        class="ghost"
        data-testid="settings-delete"
        @click="settings.remove()"
      >
        {{ deleteLabel }}
      </button>
      <button
        v-if="own"
        type="button"
        class="ghost"
        data-testid="settings-open-definition"
        @click="settings.openDefinition()"
      >
        Open file
      </button>
    </div>

    <div v-if="state.category === 'agents'" class="run">
      <slot />
    </div>

    <div class="fields">
      <label v-for="field in fields" :key="field.key" class="field">
        <span class="field-head">
          <span :class="{ changed: changed(field.key) }">{{ field.label }}</span>
          <button
            v-if="changed(field.key) && own"
            type="button"
            class="link"
            :aria-label="`Reset ${field.label}`"
            @click="
              field.key === 'harness' || field.key === 'model' || field.key === 'effort'
                ? settings.resetField('run')
                : settings.resetField(field.key)
            "
          >
            Reset
          </button>
        </span>
        <Select
          v-if="field.kind === 'select'"
          :aria-label="field.label"
          :disabled="!own"
          :value="field.value"
          :options="field.options"
          @change="changeField(field.key, $event)"
        />
        <input
          v-else
          :aria-label="field.label"
          :disabled="!own"
          :value="field.value"
          @change="changeField(field.key, ($event.target as HTMLInputElement).value)"
        />
      </label>
    </div>

    <p v-for="warning in state.warnings" :key="warning" class="warn" role="alert">{{ warning }}</p>
    <p v-for="problem in state.problems" :key="problem" class="warn" role="alert">{{ problem }}</p>

    <div v-if="originalChanged" class="stale" data-testid="settings-original">
      <div>
        <span class="strong">{{
          settings.originalIsGlobal()
            ? 'The Global version changed since you customized it.'
            : 'Rucher changed the original since you customized it.'
        }}</span>
        Your text is still the one in use.
      </div>
      <div v-if="state.showDiff" class="diff">
        <div v-for="(line, index) in diffLines()" :key="index" :class="line.add ? 'add' : 'del'">
          {{ line.text }}
        </div>
      </div>
      <div class="actions">
        <button
          type="button"
          class="ghost"
          data-testid="settings-diff"
          @click="settings.toggleDiff()"
        >
          {{ state.showDiff ? 'Hide the differences' : 'See the differences' }}
        </button>
        <button
          type="button"
          class="ghost"
          data-testid="settings-keep"
          @click="settings.original('keep')"
        >
          Keep mine
        </button>
        <button
          type="button"
          class="ghost"
          data-testid="settings-take"
          @click="settings.original('take')"
        >
          Take the new one
        </button>
      </div>
    </div>

    <label v-if="invalid" class="prompt">
      <span>File</span>
      <textarea
        :readonly="!own"
        :value="state.definitionDraft?.raw ?? shown?.raw ?? ''"
        spellcheck="false"
        data-testid="settings-raw"
        @input="typedRaw(($event.target as HTMLTextAreaElement).value)"
        @change="saveRaw()"
      />
    </label>
    <label v-else class="prompt">
      <span class="field-head">
        <span>{{
          state.category === 'presets' ? 'How to work, in your own words' : 'Prompt of the type'
        }}</span>
        <button
          v-if="layered && file?.body && own"
          type="button"
          class="link"
          data-testid="settings-reset-prompt"
          @click="settings.resetBody()"
        >
          Reset
        </button>
      </span>
      <textarea
        :readonly="!own"
        :value="state.definitionDraft?.body ?? prompt"
        spellcheck="false"
        data-testid="settings-prompt"
        @input="typedBody(($event.target as HTMLTextAreaElement).value)"
        @change="saveBody()"
      />
      <span v-if="follow" class="follow">{{ follow }}</span>
    </label>

    <div v-if="file && state.preview" class="preview">
      <div class="follow">What the file holds: only what you changed</div>
      <pre data-testid="settings-preview">{{ state.preview }}</pre>
    </div>
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.name {
  font-size: 19px;
  font-weight: 600;
}
.rename {
  margin-top: 6px;
  height: 44px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--panel-3);
  padding: 0 12px;
}
.state,
.follow {
  color: var(--muted);
  font-size: var(--fs-l);
}
.primary {
  height: 44px;
  padding: 0 18px;
  border: 0;
  border-radius: 10px;
  background: #e9e9e6;
  color: #17181b;
  font-weight: 600;
}
.ghost {
  height: 44px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: transparent;
}
.fields {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.field {
  flex: 1 1 160px;
  min-width: 0;
  max-width: 280px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: 28px;
  font-size: 14px;
  color: var(--muted);
}
.changed {
  color: var(--fg-strong);
}
.field .select,
.field input,
.prompt textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--panel-3);
  padding: 0 12px;
}
.prompt {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.prompt textarea {
  min-height: 200px;
  padding: 14px 16px;
  font-family: 'JetBrains Mono', monospace;
  resize: vertical;
}
.warn {
  margin: 0;
  color: var(--danger);
}
.stale {
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.strong {
  font-weight: 600;
}
.diff,
.preview pre {
  margin: 0;
  padding: 10px 14px;
  border-radius: 8px;
  background: #0e0f11;
  font-family: 'JetBrains Mono', monospace;
  white-space: pre-wrap;
}
.del {
  color: #f2a79f;
}
.add {
  color: #a9d6a4;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.link {
  border: 0;
  background: transparent;
  color: var(--fg-strong);
  text-decoration: underline;
}
</style>
