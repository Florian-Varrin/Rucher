<script setup lang="ts">
import { computed } from 'vue';
import type { SpecFolderView, SpecGroupLine, SpecLineAction } from '@rucher/protocol';

const props = defineProps<{
  line: SpecGroupLine;
  lineKey: string;
  // What was read of an attached folder; none for a detached one.
  view?: SpecFolderView | undefined;
  unfolded: boolean;
  // Listed with the lines of other places.
  elsewhere?: boolean;
  confirming?: { verb: string; agents: string[] } | null;
  busy: ReadonlySet<string>;
  canLaunch: boolean;
}>();
const emit = defineEmits<{
  toggle: [];
  act: [action: SpecLineAction];
  anyway: [];
  keep: [];
  show: [entry: string, event: Event];
  regen: [];
}>();

const LABELS: Record<SpecLineAction, [label: string, testid: string]> = {
  moveToSession: ['Move to this session', 'specs-move'],
  moveToWorkspace: ['Move to workspace', 'specs-move'],
  detach: ['Detach', 'specs-detach'],
  reattach: ['Reattach', 'specs-reattach'],
  remove: ['Remove from list', 'specs-remove'],
};

const detached = computed(() => props.line.was !== undefined);
const troubled = computed(
  () => !!props.view?.problem || !!props.view?.problems.length || !!props.line.missing,
);
const notes = computed(() => {
  const { place, was, missing } = props.line;
  if (detached.value) return missing ? 'Folder missing' : `was on ${was}`;
  const session = props.elsewhere && place.sessionName;
  const agent = place.agent && `agent ${place.agent}`;
  return [missing && 'Folder missing', session, agent].filter(Boolean).join(' · ');
});
const buttons = computed(() => props.line.actions.filter((action) => action !== 'reattach'));

const named = (label: string) => `${label}: ${props.line.name}`;
const busyWith = (action: string) => props.busy.has(`${props.lineKey}\n${action}`) || undefined;

function readers(change: SpecFolderView['changed'][number]): string {
  return change.readers
    .map((reader) => {
      const who = reader.agent ?? `the session ${reader.session}`;
      const job = reader.job ? ` (${reader.job})` : '';
      const at = reader.revision === null ? reader.readAt.slice(0, 10) : `rev ${reader.revision}`;
      return `${who}${job} read ${at}`;
    })
    .join(', ');
}

const listed = (entry: string) => props.line.entries?.some((item) => item.id === entry);
</script>

<template>
  <div class="row" data-testid="specs-row" :data-key="lineKey">
    <div class="top">
      <button
        type="button"
        class="name"
        data-testid="specs-line"
        :aria-expanded="unfolded"
        @click="emit('toggle')"
      >
        <span aria-hidden="true">{{ unfolded ? '▾' : '▸' }}</span>
        <span class="title">
          <b>{{ line.name }}</b>
          <span v-if="notes" class="muted small">{{ notes }}</span>
        </span>
        <span v-if="troubled" class="mark" data-testid="specs-mark" title="Has a problem">
          <span aria-hidden="true">●</span><span class="unseen">has a problem</span>
        </span>
        <span v-if="line.entries && !detached && !line.missing" class="muted small">
          {{ line.entries.length }} {{ line.entries.length === 1 ? 'entry' : 'entries' }}
        </span>
      </button>
      <button
        v-if="line.actions.includes('reattach')"
        type="button"
        class="button primary"
        data-testid="specs-reattach"
        :aria-label="named('Reattach')"
        :aria-busy="busyWith('reattach')"
        @click="emit('act', 'reattach')"
      >
        Reattach
      </button>
    </div>
    <div v-if="unfolded" class="detail">
      <p class="muted path">{{ line.folder }}</p>
      <p v-if="view && view.revision !== null" class="muted">revision {{ view.revision }}</p>
      <p v-if="view?.problem" class="error">{{ view.problem }}</p>

      <div
        v-if="confirming"
        class="confirm"
        role="alert"
        data-testid="specs-confirm"
        @keydown.esc.stop.prevent="emit('keep')"
      >
        <p>Agents at work use this spec: {{ confirming.agents.join(', ') }}.</p>
        <div class="actions">
          <button
            type="button"
            class="button danger"
            data-testid="specs-anyway"
            :aria-label="named(`${confirming.verb} anyway`)"
            :aria-busy="busyWith('anyway')"
            @click="emit('anyway')"
          >
            {{ confirming.verb }} anyway
          </button>
          <button
            type="button"
            class="button"
            data-testid="specs-keep"
            :aria-label="named('Keep it')"
            @click="emit('keep')"
          >
            Keep it
          </button>
        </div>
      </div>
      <div v-else-if="buttons.length > 0" class="actions">
        <button
          v-for="action in buttons"
          :key="action"
          type="button"
          class="button"
          :class="{ danger: action === 'detach' }"
          :data-testid="LABELS[action][1]"
          :aria-label="named(LABELS[action][0])"
          :aria-busy="busyWith(action)"
          @click="emit('act', action)"
        >
          {{ LABELS[action][0] }}
        </button>
      </div>

      <template v-if="view && view.changed.length > 0">
        <h5>Changed since read</h5>
        <ul data-testid="specs-changed">
          <li v-for="change in view.changed" :key="change.ref">
            <button
              v-if="listed(change.entry)"
              type="button"
              class="entry"
              @click="emit('show', change.entry, $event)"
            >
              {{ change.ref }}
            </button>
            <span v-else>{{ change.ref }}</span>
            <span class="muted">{{ change.change }} · {{ readers(change) }}</span>
          </li>
        </ul>
      </template>

      <template v-if="view && view.outdated.length > 0">
        <h5>Description may be out of date</h5>
        <ul data-testid="specs-outdated">
          <li v-for="id in view.outdated" :key="id">
            <button type="button" class="entry" @click="emit('show', id, $event)">{{ id }}</button>
          </li>
        </ul>
      </template>

      <template v-if="view && view.unlisted.length > 0">
        <h5>Not in the index</h5>
        <ul data-testid="specs-unlisted">
          <li v-for="file in view.unlisted" :key="file">{{ file }}</li>
        </ul>
      </template>

      <template v-if="view && view.problems.length > 0">
        <h5>Problems</h5>
        <ul data-testid="specs-problems">
          <li v-for="problem in view.problems" :key="problem">{{ problem }}</li>
        </ul>
      </template>

      <button
        v-if="view?.regen"
        type="button"
        class="button regen"
        data-testid="specs-regen"
        :disabled="!canLaunch"
        :title="canLaunch ? undefined : 'Pick a session that takes messages'"
        :aria-busy="busyWith('regen')"
        @click="emit('regen')"
      >
        Regenerate these entries
      </button>

      <ul v-if="line.entries?.length" class="entries" data-testid="specs-entries">
        <li v-for="entry in line.entries" :key="entry.id">
          <button type="button" class="entry" @click="emit('show', entry.id, $event)">
            {{ entry.id }}
          </button>
          <span class="muted">{{ entry.description }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.row {
  margin-bottom: 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.top {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 6px;
}
.button {
  padding: 3px 10px;
  border-color: var(--border-strong);
  white-space: nowrap;
}
.button:hover:not(:disabled) {
  border-color: var(--muted-2);
}
.primary {
  background: var(--fg);
  color: var(--panel);
}
.name {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 7px 10px;
  border: 0;
  background: none;
  text-align: left;
}
.title {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.title b,
.title .small {
  display: block;
}
.small {
  font-size: var(--fs-s);
}
.mark {
  color: var(--danger);
  font-size: var(--fs-xs);
}
.unseen {
  position: absolute;
  overflow: hidden;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
}
.detail {
  padding: 0 10px 8px;
  overflow-wrap: anywhere;
}
.path {
  font-family: var(--mono);
  font-size: var(--fs-s);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0 4px;
}
.confirm {
  margin-top: 8px;
  padding: 6px 10px;
  border: 1px solid var(--danger);
  border-radius: 8px;
}
h5 {
  margin: 8px 0 4px;
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
p {
  margin: 4px 0;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  padding: 2px 0;
}
.regen {
  margin-top: 8px;
}
.entries {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.entry {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-family: var(--mono);
  font-size: var(--fs-s);
  text-align: left;
}
.name:hover .title b,
.entry:hover {
  text-decoration: underline;
}
.muted {
  color: var(--muted);
}
.error {
  color: var(--danger);
  white-space: pre-wrap;
}
.danger {
  color: var(--danger);
}
button[aria-busy='true'] {
  opacity: 0.55;
  cursor: progress;
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
