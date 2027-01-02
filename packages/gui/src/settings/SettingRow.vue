<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { SettingRow, SettingRun } from '@rucher/protocol';
import { useRoom } from './room.ts';
import type { Settings, ShownRow } from './store.ts';
import Select from '../ui/Select.vue';

const props = defineProps<{
  row: ShownRow;
  settings: Settings;
  disabled: boolean;
}>();
const emit = defineEmits<{ reset: [] }>();

// `added`: not saved yet, and left out of a save until every cell is filled.
interface RecordRow {
  cells: Record<string, string>;
  added: boolean;
}

const refusal = computed(() => props.settings.refusal(props.row.key));
const room = useRoom(props);
const roomShown = room.shown;
const draft = ref(textOf(props.row));
const triple = ref(partsOf(props.row));
// Whether the field holds what the user typed.
const typed = { draft: false, triple: false };
const records = ref(savedRecords(props.row));
const keyDraft = ref('');
// A fixed list saves one cell at a time, so that a refused one takes no other with it.
const waiting = new Map<string, { id: string; column: string; value: string }>();
let saving = false;

watch(
  () => props.row,
  (row, previous) => {
    if (
      previous &&
      same(row.value, previous.value) &&
      row.typed === previous.typed &&
      same(row.parts, previous.parts) &&
      same(row.columns, previous.columns)
    ) {
      return;
    }
    // A refused value stays in its field, and what is typed past a value on its way too.
    const early = row.pending === true || previous?.pending === true;
    const refused = refusal.value !== undefined;
    if (!(typed.draft && refused)) {
      if (!early || !typed.draft || draft.value === textOf(previous!)) {
        draft.value = textOf(row);
        typed.draft = false;
      }
    }
    if (!(typed.triple && refused)) {
      if (!early || !typed.triple || same(triple.value, partsOf(previous!))) {
        triple.value = partsOf(row);
        typed.triple = false;
      }
    }
    if (row.fixed !== true || !previous) {
      records.value = [...savedRecords(row), ...records.value.filter((record) => record.added)];
    } else if (!saving) {
      settle(recordsOf(previous));
    }
  },
);

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const blocked = computed(() => props.disabled || props.row.locked !== null);
const keyId = computed(() => keyOf(props.row)?.id ?? '');
const revealed = computed(() => props.settings.state.revealed[keyId.value]);
const run = computed(() => runOf(props.row.value));
const chips = computed(() => (Array.isArray(props.row.value) ? props.row.value : []));

const listOptions = computed(() =>
  (props.row.values ?? []).map((choice, index) => ({ value: String(index), label: choice.label })),
);
const harnessOptions = computed(() => [
  { value: '', label: props.row.choices?.empty.harness ?? '' },
  ...(props.row.choices?.harnesses ?? []).map((harness) => ({
    value: harness.id,
    label: harness.off ? `${harness.label} (off)` : harness.label,
    disabled: harness.off,
  })),
]);
const modelOptions = computed(() => [
  { value: '', label: props.row.choices?.empty.model ?? '' },
  ...(props.row.choices?.harnesses.find((item) => item.id === run.value.harness)?.models ?? []).map(
    (model) => ({ value: model.id, label: model.label }),
  ),
]);
const effortOptions = computed(() => [
  { value: '', label: props.row.choices?.empty.effort ?? '' },
  ...effortChoices().map((effort) => ({ value: effort, label: effort })),
]);

function textOf(row: SettingRow): string {
  if (row.typed !== null) return row.typed;
  if (typeof row.value === 'string' || typeof row.value === 'number') return String(row.value);
  return '';
}

function partsOf(row: SettingRow): Record<string, string> {
  const value =
    row.value && typeof row.value === 'object' ? (row.value as Record<string, unknown>) : {};
  return Object.fromEntries(
    (row.parts ?? []).map((part) => [part.id, String(value[part.id] ?? '')]),
  );
}

function recordsOf(row: SettingRow): Record<string, string>[] {
  if (!Array.isArray(row.value)) return [];
  return row.value.map((item) => {
    const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    return Object.fromEntries(
      (row.columns ?? []).map((column) => [column.id, String(record[column.id] ?? '')]),
    );
  });
}

function savedRecords(row: SettingRow): RecordRow[] {
  return recordsOf(row).map((cells) => ({ cells, added: false }));
}

/** A fixed list shows what is saved, except in the cells typed since `base`. */
function settle(base: Record<string, string>[]): void {
  records.value = savedRecords(props.row).map((record) => {
    const { id } = record.cells;
    const was = base.find((cells) => cells.id === id);
    const now = records.value.find((item) => item.cells.id === id)?.cells;
    if (!was || !now) return record;
    for (const column in record.cells) {
      if (now[column] !== was[column]) record.cells[column] = now[column]!;
    }
    return record;
  });
}

function keyOf(row: SettingRow): { id: string; set: boolean; variable: string | null } | null {
  const value = row.value;
  if (!value || typeof value !== 'object') return null;
  const item = value as { id?: string; set?: boolean; variable?: string | null };
  return item.id ? { id: item.id, set: item.set === true, variable: item.variable ?? null } : null;
}

function envOf(row: SettingRow): { variable: string | null; found: boolean } {
  const value = row.value as { variable?: string | null; found?: boolean } | null;
  return { variable: value?.variable ?? null, found: value?.found === true };
}

function loginOf(row: SettingRow) {
  return row.value as {
    harness: string;
    status: string;
    action: { id: 'login' | 'cancel'; label: string } | null;
    variable: string | null;
    error: string | null;
  };
}

function listIndex(row: SettingRow): string {
  const at = (row.values ?? []).findIndex((choice) => same(choice.value, row.value));
  return at < 0 ? '' : String(at);
}

function pickList(row: SettingRow, index: string): void {
  const choice = (row.values ?? [])[Number(index)];
  if (choice) void write(choice.value);
}

function columnOptions(column: NonNullable<SettingRow['columns']>[number], current = '') {
  return (column.values ?? [])
    .filter((choice) => !choice.kept || String(choice.value) === current)
    .map((choice) => ({ value: String(choice.value), label: choice.label }));
}

function columnChoice(column: NonNullable<SettingRow['columns']>[number], raw: string): unknown {
  return (column.values ?? []).find((choice) => String(choice.value) === raw)?.value ?? raw;
}

function recordsPayload(sent: RecordRow[]): Record<string, unknown>[] {
  return sent.map(({ cells }) => {
    const out: Record<string, unknown> = { ...cells };
    for (const column of props.row.columns ?? []) {
      if (column.control === 'list') out[column.id] = columnChoice(column, cells[column.id] ?? '');
      if (column.control === 'switch') out[column.id] = cells[column.id] === 'true';
    }
    return out;
  });
}

function runOf(value: unknown): SettingRun {
  return value && typeof value === 'object' ? (value as SettingRun) : {};
}

async function write(value: unknown): Promise<boolean> {
  return props.settings.change(props.row.key, value);
}

// Enter then Tab would save twice, and the second Undo would bring back the same value.
let sending: string | null = null;

function saveText(): void {
  const sent = draft.value;
  if (blocked.value) return;
  if (sent === (sending ?? textOf(props.row))) {
    // Typed back to what holds: nothing left to say of the refused one.
    if (sending === null) props.settings.clearRefusal(props.row.key);
    return;
  }
  sending = sent;
  void write(sent).then(() => {
    if (sending === sent) sending = null;
  });
}

// What was typed gives way to the inherited value.
function reset(): void {
  typed.draft = typed.triple = false;
  emit('reset');
}

function saveTriple(): void {
  if (blocked.value) return;
  const next = { ...triple.value };
  if (JSON.stringify(next) === JSON.stringify(partsOf(props.row))) return;
  void write(next);
}

function filled(record: RecordRow): boolean {
  return (props.row.columns ?? []).every(
    (column) =>
      column.readOnly ||
      (record.cells[column.id] ?? '').trim() !== '' ||
      column.values?.some((choice) => choice.value === ''),
  );
}

async function saveRecords(revert?: () => void): Promise<void> {
  if (blocked.value) return;
  const sent = records.value.filter((record) => !record.added || filled(record));
  if (
    same(
      sent.map((record) => record.cells),
      recordsOf(props.row),
    )
  )
    return;
  const added = sent.filter((record) => record.added);
  for (const record of added) record.added = false;
  if (await write(recordsPayload(sent))) return;
  for (const record of added) record.added = true;
  revert?.();
}

function cellPayload(id: string, column: string, value: string): Record<string, unknown>[] {
  const rows = savedRecords(props.row);
  for (const { cells } of rows) if (cells.id === id) cells[column] = value;
  const editable = (props.row.columns ?? []).filter((item) => !item.readOnly);
  return recordsPayload(rows).map((out) => {
    for (const item of editable) {
      if (out.id !== id || item.id !== column) delete out[item.id];
    }
    return out;
  });
}

async function saveCell(record: RecordRow, edited: string): Promise<void> {
  if (props.row.fixed !== true) return saveRecords();
  if (blocked.value) return;
  const sensor = record.cells.id ?? '';
  const cellKey = `${sensor}\n${edited}`;
  waiting.delete(cellKey);
  waiting.set(cellKey, { id: sensor, column: edited, value: record.cells[edited] ?? '' });
  if (saving) return;
  saving = true;
  // Once unmounted, the row no longer follows what was accepted.
  const accepted = new Set<string>();
  for (const [key, { id, column, value }] of waiting) {
    waiting.delete(key);
    const base = recordsOf(props.row);
    const saved = base.find((cells) => cells.id === id);
    if (!saved || (saved[column] === value && !accepted.has(key))) continue;
    const payload = cellPayload(id, column, value);
    saved[column] = value;
    if (await write(payload)) accepted.add(key);
    settle(base);
  }
  saving = false;
}

function flip(): void {
  if (blocked.value) return;
  void write(props.row.value !== true);
}

function toggleChip(choice: { value: unknown; label: string }): void {
  if (blocked.value) return;
  const current = chips.value;
  const same = (item: unknown) => JSON.stringify(item) === JSON.stringify(choice.value);
  if (!current.some(same) && chipOff(choice)) return;
  const next = current.some(same)
    ? current.filter((item) => !same(item))
    : [...current, choice.value];
  void write(next);
}

function chipOn(value: unknown): boolean {
  return chips.value.some((item) => JSON.stringify(item) === JSON.stringify(value));
}

function chipOff(choice: { label: string }): boolean {
  return choice.label.endsWith(' (off)');
}

function setHarness(harness: string): void {
  void write({ harness: (harness || undefined) as SettingRun['harness'] });
}

function setModel(model: string): void {
  void write({ harness: run.value.harness, model: model || undefined });
}

function setEffort(effort: string): void {
  void write({
    harness: run.value.harness,
    model: run.value.model,
    effort: (effort || undefined) as SettingRun['effort'],
  });
}

function effortChoices(): string[] {
  const listed =
    props.row.choices?.harnesses
      .find((item) => item.id === run.value.harness)
      ?.models.find((item) => item.id === run.value.model)?.efforts ?? [];
  const current = run.value.effort;
  return current && !listed.includes(current) ? [...listed, current] : listed;
}

function addRecord(): void {
  const cells = Object.fromEntries(
    (props.row.columns ?? []).map((column) => [
      column.id,
      column.control === 'switch' ? 'false' : '',
    ]),
  );
  records.value = [...records.value, { cells, added: true }];
}

function removeRecord(index: number): void {
  const previous = records.value;
  records.value = previous.filter((_, at) => at !== index);
  void saveRecords(() => {
    records.value = previous;
  });
}

function setCell(record: RecordRow, id: string, value: string): void {
  const previous = record.cells[id] ?? '';
  record.cells[id] = value;
  if (props.row.fixed === true) {
    void saveCell(record, id);
    return;
  }
  void saveRecords(() => {
    record.cells[id] = previous;
  });
}

async function saveKey(): Promise<void> {
  if (!keyId.value || keyDraft.value === '') return;
  if (await props.settings.saveKey(keyId.value, keyDraft.value)) keyDraft.value = '';
}

function removeKey(): void {
  if (!keyId.value) return;
  void props.settings.saveKey(keyId.value, '');
}
</script>

<template>
  <div class="row" :data-testid="`setting-${row.key}`" :data-setting="row.key">
    <div class="copy">
      <div class="head">
        <span :id="`label-${row.key}`" class="label">{{ row.label }}</span>
        <span v-if="row.changed" class="changed">Changed</span>
        <span v-if="row.version" class="from">from {{ row.version }}</span>
      </div>
      <p class="explain">{{ row.explanation }}</p>
      <p class="source">
        {{ row.sourceText }}
        <button
          v-if="row.reset && !blocked"
          type="button"
          class="link"
          :data-testid="`reset-${row.key}`"
          @click="reset"
        >
          {{ row.reset }}
        </button>
      </p>
      <p v-if="row.locked" class="lock">{{ row.locked }}</p>
      <p v-if="row.error" class="error" role="alert">{{ row.error }}</p>
      <p v-if="refusal" class="error" role="alert" data-testid="setting-refused">{{ refusal }}</p>
      <p v-if="row.reading" class="reading">{{ row.reading }}</p>
      <div v-if="row.room && roomShown" class="reading" data-testid="room-told">
        <p v-if="!row.room.custom">{{ row.room.automatic }}</p>
        <template v-else>
          <p>{{ roomShown.text }}</p>
          <p v-if="roomShown.note">{{ roomShown.note }}</p>
        </template>
      </div>
    </div>
    <div class="control">
      <button
        v-if="row.control === 'switch'"
        type="button"
        role="switch"
        class="switch"
        :aria-checked="row.value === true"
        :aria-labelledby="`label-${row.key}`"
        :disabled="blocked"
        :data-testid="`switch-${row.key}`"
        @click="flip"
      >
        <span class="track" :class="{ on: row.value === true }"><span class="knob" /></span>
      </button>

      <Select
        v-else-if="row.control === 'list'"
        class="field"
        :aria-labelledby="`label-${row.key}`"
        :disabled="blocked"
        :value="listIndex(row)"
        :options="listOptions"
        :data-testid="`list-${row.key}`"
        @change="pickList(row, $event)"
      />

      <div v-else-if="row.room && roomShown" class="room" data-testid="room">
        <div class="modes" role="group" :aria-labelledby="`label-${row.key}`">
          <button
            type="button"
            :aria-pressed="!row.room.custom"
            :disabled="blocked"
            data-testid="room-automatic"
            @click="room.automatic()"
          >
            Automatic
          </button>
          <button
            type="button"
            :aria-pressed="row.room.custom"
            :disabled="blocked"
            data-testid="room-custom"
            @click="room.custom()"
          >
            Custom
          </button>
        </div>
        <div v-if="row.room.custom" class="slider">
          <input
            type="range"
            min="20"
            max="100"
            step="10"
            :value="roomShown.position"
            :disabled="blocked"
            aria-label="Maximum, percent of the machine"
            :aria-valuetext="`${roomShown.percent}%. ${roomShown.text}`"
            data-testid="room-slider"
            @keydown="room.push($event.key)"
            @input="room.drag(Number(($event.target as HTMLInputElement).value))"
            @change="room.release(Number(($event.target as HTMLInputElement).value))"
          />
          <strong data-testid="room-percent">{{ roomShown.percent }}%</strong>
        </div>
      </div>

      <label v-else-if="row.control === 'text'" class="text">
        <input
          v-model="draft"
          class="field"
          :type="row.input === 'number' ? 'text' : 'text'"
          :placeholder="row.placeholder ?? ''"
          :disabled="blocked"
          :aria-labelledby="`label-${row.key}`"
          :data-testid="`text-${row.key}`"
          @input="typed.draft = true"
          @change="saveText"
          @keydown.enter.prevent="saveText"
        />
        <span v-if="row.unit">{{ row.unit }}</span>
      </label>

      <div v-else-if="row.control === 'run'" class="run" :data-testid="`run-${row.key}`">
        <Select
          class="field"
          :aria-label="`${row.label} harness`"
          :disabled="blocked"
          :value="run.harness ?? ''"
          :options="harnessOptions"
          @change="setHarness"
        />
        <Select
          class="field"
          :aria-label="`${row.label} model`"
          :disabled="blocked"
          :value="run.model ?? ''"
          :options="modelOptions"
          @change="setModel"
        />
        <Select
          class="field"
          :aria-label="`${row.label} effort`"
          :disabled="blocked"
          :value="run.effort ?? ''"
          :options="effortOptions"
          @change="setEffort"
        />
      </div>

      <div v-else-if="row.control === 'chips'" class="chips" :data-testid="`chips-${row.key}`">
        <button
          v-for="choice in row.values ?? []"
          :key="JSON.stringify(choice.value)"
          type="button"
          :aria-pressed="chipOn(choice.value)"
          :disabled="blocked || (chipOff(choice) && !chipOn(choice.value))"
          :class="{ on: chipOn(choice.value) }"
          @click="toggleChip(choice)"
        >
          {{ choice.label }}
        </button>
      </div>

      <div v-else-if="row.control === 'triple'" class="triple" :data-testid="`triple-${row.key}`">
        <label v-for="part in row.parts ?? []" :key="part.id">
          <span>{{ part.label }}</span>
          <input
            v-model="triple[part.id]"
            class="field"
            :disabled="blocked"
            :aria-label="part.label"
            @input="typed.triple = true"
            @change="saveTriple"
            @keydown.enter.prevent="saveTriple"
          />
        </label>
      </div>

      <div v-else-if="row.control === 'key'" class="key" :data-testid="`key-${row.key}`">
        <p v-if="keyOf(row)?.variable" class="env">
          <code>{{ keyOf(row)?.variable }}</code>
        </p>
        <template v-else>
          <input
            v-model="keyDraft"
            class="field"
            :type="revealed ? 'text' : 'password'"
            :placeholder="keyOf(row)?.set ? '••••••••' : 'Not set'"
            :disabled="blocked"
            :aria-labelledby="`label-${row.key}`"
            autocomplete="off"
            @keydown.enter.prevent="saveKey"
            @change="saveKey"
          />
          <button
            type="button"
            class="ghost"
            :disabled="blocked || !keyOf(row)?.set"
            :aria-label="revealed ? 'Hide the key' : 'Show the key'"
            @click="revealed ? settings.hideKey(keyId) : settings.reveal(keyId)"
          >
            {{ revealed ? 'Hide' : 'Show' }}
          </button>
          <button
            v-if="keyOf(row)?.set"
            type="button"
            class="ghost"
            :disabled="blocked"
            data-testid="key-remove"
            @click="removeKey"
          >
            Remove
          </button>
          <span v-if="revealed" class="shown">{{ revealed }}</span>
        </template>
      </div>

      <p v-else-if="row.control === 'env'" class="env" :data-testid="`env-${row.key}`">
        <code>{{ envOf(row).variable ?? 'No variable' }}</code>
        <span>{{ envOf(row).found ? 'found' : 'not found' }}</span>
      </p>

      <div v-else-if="row.control === 'login'" class="login" :data-testid="`login-${row.key}`">
        <span>{{ loginOf(row).status }}</span>
        <span v-if="loginOf(row).error" class="error" role="alert">{{ loginOf(row).error }}</span>
        <span v-if="loginOf(row).variable" class="env">{{ loginOf(row).variable }}</span>
        <button
          v-if="loginOf(row).action"
          type="button"
          class="ghost"
          :disabled="blocked"
          @click="settings.login(loginOf(row).harness, loginOf(row).action!.id)"
        >
          {{ loginOf(row).action!.label }}
        </button>
      </div>

      <div
        v-else-if="row.control === 'records'"
        class="records"
        :data-testid="`records-${row.key}`"
      >
        <table>
          <thead>
            <tr>
              <th v-for="column in row.columns ?? []" :key="column.id">{{ column.label }}</th>
              <th v-if="row.fixed !== true" />
            </tr>
          </thead>
          <tbody>
            <tr v-for="(record, index) in records" :key="index">
              <td v-for="column in row.columns ?? []" :key="column.id">
                <button
                  v-if="column.control === 'switch'"
                  type="button"
                  role="switch"
                  :aria-checked="record.cells[column.id] === 'true'"
                  :disabled="blocked || column.readOnly"
                  @click="
                    setCell(
                      record,
                      column.id,
                      record.cells[column.id] === 'true' ? 'false' : 'true',
                    )
                  "
                >
                  {{ record.cells[column.id] === 'true' ? 'On' : 'Off' }}
                </button>
                <Select
                  v-else-if="column.control === 'list'"
                  class="field"
                  :disabled="blocked || column.readOnly"
                  :aria-label="column.label"
                  :value="record.cells[column.id] ?? ''"
                  :options="columnOptions(column, record.cells[column.id])"
                  @change="setCell(record, column.id, $event)"
                />
                <input
                  v-else
                  v-model="record.cells[column.id]"
                  class="field"
                  :disabled="blocked || column.readOnly"
                  :aria-label="column.label"
                  @change="saveCell(record, column.id)"
                />
                <span v-if="column.unit">{{ column.unit }}</span>
              </td>
              <td v-if="row.fixed !== true">
                <button
                  type="button"
                  class="ghost"
                  :disabled="blocked"
                  @click="removeRecord(index)"
                >
                  Remove
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <button
          v-if="row.fixed !== true"
          type="button"
          class="ghost"
          :disabled="blocked"
          @click="addRecord"
        >
          Add
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 28px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border);
}
.copy {
  flex: 1 1 280px;
  min-width: 0;
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
}
.label {
  font-weight: 500;
}
.changed {
  font-size: var(--fs-s);
  padding: 0 8px;
  border-radius: 6px;
  background: var(--fg);
  color: var(--bg);
  font-weight: 500;
}
.from {
  font-size: var(--fs-s);
  padding: 0 8px;
  border-radius: 6px;
  background: var(--selected);
  color: var(--fg-2);
}
.explain {
  margin: 0;
  font-size: var(--fs-l);
  color: var(--fg-2);
}
.source,
.lock,
.reading {
  margin: 0;
  font-size: var(--fs);
  color: var(--muted);
}
.error {
  margin: 0;
  color: var(--danger);
  font-size: var(--fs-l);
}
.link {
  border: 0;
  background: transparent;
  padding: 4px 0 4px 8px;
  color: var(--fg);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.control {
  flex: 0 1 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.field {
  height: 44px;
  min-width: 0;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--panel-3);
  padding: 0 12px;
}
.reading p {
  margin: 0;
}
.room {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}
.modes {
  display: flex;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
}
.modes button {
  height: 42px;
  border: 0;
  background: transparent;
  padding: 0 16px;
}
.modes button[aria-pressed='true'] {
  background: var(--fg);
  color: var(--bg);
  font-weight: 500;
}
.modes button:focus-visible {
  outline-offset: -3px;
}
.slider {
  display: flex;
  align-items: center;
  gap: 10px;
}
.slider input {
  width: 220px;
  height: 36px;
  accent-color: var(--fg);
}
.slider strong {
  min-width: 5ch;
  text-align: right;
}
.switch {
  width: 60px;
  height: 44px;
  border: 0;
  background: transparent;
  padding: 7px 4px;
}
.track {
  display: flex;
  width: 52px;
  height: 30px;
  box-sizing: border-box;
  padding: 4px;
  border-radius: 15px;
  background: var(--border-strong);
}
.track.on {
  background: var(--fg);
  justify-content: flex-end;
}
.knob {
  width: 22px;
  height: 22px;
  border-radius: 11px;
  background: var(--bg);
}
.track.on .knob {
  background: var(--panel-2);
}
.run,
.triple,
.chips,
.key,
.login,
.records {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.chips button,
.ghost {
  height: 44px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: transparent;
}
.chips button.on {
  background: var(--fg);
  color: var(--bg);
}
.triple label,
.text {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
}
.env {
  font-family: var(--mono);
  display: flex;
  gap: 8px;
}
.records .field {
  box-sizing: border-box;
  width: 100%;
}
.records .field:has(+ span) {
  width: calc(100% - 32px);
  margin-right: 6px;
}
.records table {
  flex: 1 1 100%;
  border-collapse: collapse;
}
.records th,
.records td {
  padding: 4px;
  text-align: left;
  font-weight: 400;
  white-space: nowrap;
}
</style>
