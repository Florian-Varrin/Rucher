<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { enterPick, pickOutcome } from './confirm.ts';
import { type FoundSession, MIN_QUERY } from './search.ts';

export interface PaletteAction {
  id: string;
  label: string;
  keys?: string | undefined;
  // A second pick confirms: the row then shows this text.
  confirm?: string | undefined;
  run: () => void;
}

const SEARCH_DELAY_MS = 250;

const props = defineProps<{
  open: boolean;
  actions: PaletteAction[];
  // The dormant sessions of the workspace, listed before any query when `dormantOnly`.
  dormant?: FoundSession[];
  dormantOnly?: boolean;
  // What was already typed where the palette was asked from.
  initial?: string;
  find?: (question: string, all: boolean) => Promise<FoundSession[]>;
}>();
const emit = defineEmits<{ close: []; open: [session: string]; resume: [session: string] }>();
const query = ref('');
const everywhere = ref(false);
const found = ref<FoundSession[]>([]);
const searching = ref(false);
const searched = ref(false);
const searchError = ref<string | null>(null);
const armed = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let token = 0;
const field = ref<HTMLInputElement | null>(null);
const needle = computed(() => query.value.trim());
const searchable = computed(() => needle.value.length >= MIN_QUERY && props.find !== undefined);
const filtered = computed(() => {
  if (props.dormantOnly && !needle.value) return [];
  const text = query.value.trim().toLowerCase();
  return text
    ? props.actions.filter((action) => action.label.toLowerCase().includes(text))
    : props.actions;
});

const sessions = computed(() => {
  if (!searchable.value && props.dormantOnly) return props.dormant ?? [];
  const listed = new Set(filtered.value.map((action) => action.id));
  return found.value.filter((session) => !listed.has(`session-${session.id}`));
});
const noneFound = computed(
  () =>
    searchable.value &&
    searched.value &&
    !searching.value &&
    !searchError.value &&
    found.value.length === 0,
);

function search(): void {
  clearTimeout(timer);
  const mine = ++token;
  if (!searchable.value) {
    found.value = [];
    searched.value = false;
    searching.value = false;
    searchError.value = null;
    return;
  }
  searching.value = true;
  timer = setTimeout(async () => {
    try {
      const rows = await props.find!(needle.value, everywhere.value);
      if (mine !== token) return;
      found.value = rows;
      searched.value = true;
      searchError.value = null;
    } catch (error) {
      if (mine === token) searchError.value = (error as Error).message;
    } finally {
      if (mine === token) searching.value = false;
    }
  }, SEARCH_DELAY_MS);
}

watch([query, everywhere], () => {
  armed.value = null;
  search();
});
onUnmounted(() => clearTimeout(timer));

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    query.value = props.initial ?? '';
    armed.value = null;
    everywhere.value = false;
    found.value = [];
    searched.value = false;
    searchError.value = null;
    token++;
    search();
    await nextTick();
    field.value?.focus();
  },
);

function pick(action: PaletteAction): void {
  const outcome = pickOutcome(action, armed.value);
  armed.value = outcome.armed;
  if (!outcome.run) return;
  emit('close');
  action.run();
}

function openSession(session: FoundSession, resume: boolean): void {
  emit('close');
  if (resume) emit('resume', session.id);
  else emit('open', session.id);
}

function key(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('close');
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const action = enterPick(filtered.value, armed.value);
    if (action) pick(action);
  }
}
</script>

<template>
  <div v-if="open" class="backdrop" data-testid="palette" @click.self="emit('close')">
    <div class="palette" role="dialog" aria-label="Palette" @keydown="key">
      <input
        ref="field"
        v-model="query"
        data-testid="palette-query"
        aria-label="Filter actions"
        :placeholder="dormantOnly ? 'Find a dormant session…' : 'Find an action or a session…'"
      />
      <label v-if="find" class="everywhere">
        <input v-model="everywhere" type="checkbox" data-testid="palette-all" />
        all workspaces
      </label>
      <ul>
        <li v-for="action in filtered" :key="action.id">
          <button type="button" :data-testid="`palette-${action.id}`" @click="pick(action)">
            <span class="label">{{ armed === action.id ? action.confirm : action.label }}</span>
            <kbd v-if="action.keys" data-testid="palette-keys">{{ action.keys }}</kbd>
          </button>
        </li>
      </ul>
      <section
        v-if="sessions.length > 0 || searching || searchError"
        aria-label="Sessions"
        data-testid="palette-sessions"
      >
        <h3>Sessions</h3>
        <p v-if="searchError" class="note" role="alert">{{ searchError }}</p>
        <p v-else-if="searching && sessions.length === 0" class="note">Searching…</p>
        <ul>
          <li v-for="session in sessions" :key="session.id" class="found">
            <button
              type="button"
              class="open"
              :data-testid="`palette-session-${session.name}`"
              @click="openSession(session, false)"
            >
              <span class="who">{{ session.workspace }} / {{ session.name }}</span>
              <span class="age" :class="session.age" data-testid="palette-age">{{
                session.age
              }}</span>
              <span v-if="session.snippet" class="snippet">{{ session.snippet }}</span>
            </button>
            <button
              v-if="session.resumable"
              type="button"
              class="resume"
              :data-testid="`palette-resume-${session.name}`"
              @click="openSession(session, true)"
            >
              Resume
            </button>
          </li>
        </ul>
      </section>
      <p v-else-if="noneFound" class="note" data-testid="palette-none">No session found.</p>
      <p v-else-if="dormantOnly && !needle" class="note" data-testid="palette-empty">
        No dormant session.
      </p>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  background: rgb(0 0 0 / 0.55);
  display: flex;
  justify-content: center;
  padding-top: 12vh;
  z-index: 20;
}
.palette {
  width: min(32rem, 92vw);
  background: var(--panel-2);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  padding: 8px;
  height: fit-content;
  max-height: 76vh;
  overflow-y: auto;
  box-shadow: 0 16px 48px rgb(0 0 0 / 0.5);
  font-size: var(--fs-l);
}
input {
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  color: inherit;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 7px 10px;
}
ul {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
}
button {
  all: unset;
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 6px 10px;
  border-radius: 4px;
  color: var(--fg-2);
  font-size: var(--fs);
  cursor: pointer;
}
.everywhere {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-top: 6px;
  font-size: var(--fs-s);
  color: var(--muted);
}
.everywhere input {
  width: auto;
}
h3 {
  margin: 10px 10px 2px;
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
.note {
  margin: 4px 10px;
  font-size: var(--fs-s);
  color: var(--muted);
}
.found {
  display: flex;
  align-items: stretch;
}
.found .open {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
}
.found .resume {
  width: auto;
  flex: none;
  color: var(--accent);
}
.age {
  font-size: var(--fs-xs);
  color: var(--muted);
}
.snippet {
  flex-basis: 100%;
  font-size: var(--fs-s);
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
li > button:not(.open):not(.resume) {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
kbd {
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--muted);
}
button:hover,
button:focus-visible {
  background: var(--selected);
  color: var(--fg);
}
</style>
