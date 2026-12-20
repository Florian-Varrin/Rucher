<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import { CONFIG_KEY, CONFIG_PANELS, createLayout } from '../layout/layout.ts';
import Splitter from '../layout/Splitter.vue';
import type { Pupitre } from '../pupitre/store.ts';
import Pills from '../ui/Pills.vue';

const props = defineProps<{
  pupitre: Pupitre;
  open: boolean;
  workspace: string | null;
  page?: boolean;
}>();
const emit = defineEmits<{ close: [] }>();
const layout = createLayout(globalThis.localStorage, CONFIG_KEY, CONFIG_PANELS);
const shown = ref<MethodResult<'config.show'> | null>(null);
const error = ref<string | null>(null);
const scope = ref<string | null>(props.workspace);
const active = computed(() => props.open);
watch(
  () => props.workspace,
  (workspace) => (scope.value = workspace),
);

const AUTONOMY = ['off', 'assist', 'auto', 'bot'];
const SECTIONS = ['Providers', 'Notifications', 'Harnesses', 'Workspace', 'Server & remote'];

const workspaces = computed(() =>
  (props.pupitre.state.snapshot?.workspaces ?? []).flatMap((view) =>
    view.workspace
      ? [
          {
            name: view.workspace,
            sessions: view.sessions.map((session) => session.name ?? session.id),
          },
        ]
      : [],
  ),
);

watch(
  () => [active.value, scope.value] as const,
  async ([isActive, workspace]) => {
    if (!isActive) return;
    error.value = null;
    try {
      shown.value = await props.pupitre.request('config.show', workspace ? { workspace } : {});
    } catch (caught) {
      shown.value = null;
      error.value = (caught as Error).message;
    }
  },
  { immediate: true },
);

const level = computed(() => (scope.value ? 'workspace' : 'global'));
const atLevel = computed(() =>
  Object.entries(shown.value?.values ?? {}).filter(
    ([key]) => shown.value?.sources[key]?.level === level.value,
  ),
);
const written = computed(() =>
  atLevel.value.filter(([key]) => shown.value?.sources[key]?.origin === 'key'),
);
const profiles = computed(() => {
  const byProfile = new Map<string, [string, unknown][]>();
  for (const entry of atLevel.value) {
    const origin = shown.value?.sources[entry[0]]?.origin ?? '';
    if (origin === 'key') continue;
    byProfile.set(origin, [...(byProfile.get(origin) ?? []), entry]);
  }
  return [...byProfile];
});

function text(value: unknown): string {
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
}

// The keys are dotted paths: `run.default` is `default` under `run`. Config files are JSON.
function jsonOf(entries: [string, unknown][]): string {
  const tree: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    const path = key.split('.');
    const last = path.pop()!;
    let node = tree;
    for (const part of path) node = (node[part] ??= {}) as Record<string, unknown>;
    node[last] = value;
  }
  return JSON.stringify(tree, null, 2);
}

const value = (key: string): string | undefined => {
  const found = shown.value?.values[key];
  return found === undefined ? undefined : text(found);
};
const runKinds = computed(() =>
  Object.keys(shown.value?.values ?? {}).filter(
    (key) => key.startsWith('run.') && key !== 'run.default',
  ),
);
const autonomy = computed(() => value('autonomy'));
const autonomyOptions = computed(() => {
  const names = new Set(AUTONOMY);
  if (autonomy.value) names.add(autonomy.value);
  for (const source of Object.values(shown.value?.sources ?? {})) {
    if (source.origin.startsWith('profile ')) names.add(source.origin.slice('profile '.length));
  }
  return [...names];
});
const sourceOf = (key: string): string =>
  `${shown.value?.sources[key]?.level} · ${shown.value?.sources[key]?.origin}`;
</script>

<template>
  <div
    v-if="active"
    :class="page ? 'page' : 'backdrop'"
    data-testid="config"
    @click.self="!page && emit('close')"
  >
    <div
      class="config"
      :class="{ modal: !page }"
      :role="page ? undefined : 'dialog'"
      aria-labelledby="config-title"
    >
      <aside class="scopes" :style="{ width: `${layout.widths.left}px` }">
        <h3>Scope</h3>
        <button
          type="button"
          class="scope"
          :aria-current="scope === null"
          data-testid="config-scope-global"
          @click="scope = null"
        >
          Global
        </button>
        <template v-for="entry in workspaces" :key="entry.name">
          <button
            type="button"
            class="scope"
            :aria-current="scope === entry.name"
            :data-testid="`config-scope-${entry.name}`"
            @click="scope = entry.name"
          >
            {{ entry.name }}
          </button>
          <button
            v-for="session in entry.sessions"
            :key="session"
            type="button"
            class="scope session"
            disabled
            title="not available yet"
          >
            session {{ session }}
          </button>
        </template>
        <h3>Sections</h3>
        <button type="button" class="scope" aria-current="true">Essentials</button>
        <button
          v-for="section in SECTIONS"
          :key="section"
          type="button"
          class="scope"
          disabled
          title="not available yet"
        >
          {{ section }}
        </button>
        <p class="muted small">Dimmed sections are not available yet.</p>
      </aside>
      <Splitter
        :layout="layout"
        side="left"
        label="Resize the scopes"
        testid="config-splitter-left"
      />

      <div class="content">
        <header>
          <h2 id="config-title">Essentials</h2>
          <span class="muted">read-only</span>
          <button
            v-if="!page"
            type="button"
            class="close"
            aria-label="Close config"
            data-testid="config-close"
            @click="emit('close')"
          >
            ✕
          </button>
        </header>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <template v-else-if="shown">
          <p v-for="problem in shown.problems" :key="problem" class="error" role="alert">
            {{ problem }}
          </p>
          <section class="setting">
            <div class="name">Run<small>run</small></div>
            <div class="controls">
              <div class="line">
                <span class="key">default</span>
                <Pills
                  :model-value="value('run.default')"
                  label="Run default"
                  :options="value('run.default') ? [value('run.default')!] : []"
                  readonly
                />
                <span v-if="!value('run.default')" class="muted">not set</span>
              </div>
              <div v-for="key in runKinds" :key="key" class="line">
                <span class="key">{{ key.slice(4) }}</span>
                <Pills :model-value="value(key)" :label="key" :options="[value(key)!]" readonly />
              </div>
            </div>
          </section>
          <section class="setting">
            <div class="name">Autonomy<small>autonomy</small></div>
            <div class="controls">
              <Pills :model-value="autonomy" label="Autonomy" :options="autonomyOptions" readonly />
              <p class="muted small">
                {{ autonomy ? sourceOf('autonomy') : 'not available yet' }}
              </p>
            </div>
          </section>
          <section class="setting">
            <div class="name">Decider<small>decider</small></div>
            <div class="controls">
              <Pills
                :model-value="value('decider')"
                label="Decider"
                :options="value('decider') ? [value('decider')!] : []"
                readonly
              />
              <p class="muted small">
                {{ value('decider') ? sourceOf('decider') : 'not available yet' }}
              </p>
            </div>
          </section>
          <details class="detail">
            <summary>Detailed config · {{ written.length }} key(s) written at this level</summary>
            <dl>
              <template v-for="(entry, key) in shown.values" :key="key">
                <dt>{{ key }}</dt>
                <dd>
                  {{ text(entry) }}
                  <span class="muted">{{ sourceOf(String(key)) }}</span>
                </dd>
              </template>
            </dl>
          </details>
        </template>
      </div>

      <Splitter
        :layout="layout"
        side="right"
        label="Resize the file panel"
        testid="config-splitter-right"
      />
      <aside class="file" :style="{ width: `${layout.widths.right}px` }">
        <h3>File</h3>
        <pre data-testid="config-file">{{
          written.length ? jsonOf(written) : '// nothing written at this level'
        }}</pre>
        <template v-for="[origin, entries] in profiles" :key="origin">
          <p class="muted small">from {{ origin }}</p>
          <pre>{{ jsonOf(entries) }}</pre>
        </template>
        <p class="muted small">
          Only what is written at this level appears. The rest comes from the defaults, the profiles
          or the levels below.
        </p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  background: rgb(0 0 0 / 55%);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 15;
}
.page {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.config {
  flex: 1;
  display: flex;
  min-height: 0;
  min-width: 0;
  background: var(--bg, #131417);
  color: var(--fg, #e6e6e3);
}
.config.modal {
  flex: none;
  width: min(72rem, 96vw);
  height: min(40rem, 90vh);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 8px;
}
.scopes,
.file {
  flex: none;
  padding: 16px 10px;
  overflow-y: auto;
}
.content {
  flex: 1;
  min-width: 0;
  padding: 18px 24px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
h2 {
  margin: 0;
  font-size: 16px;
}
h3 {
  margin: 10px 8px 6px;
  font-size: var(--fs-s, 11px);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted, #9c9c96);
}
header {
  display: flex;
  align-items: baseline;
  gap: 12px;
}
.close {
  margin-left: auto;
}
.scope {
  display: block;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  color: var(--fg-2, #c8c8c3);
  padding: 6px 8px;
  border-radius: 6px;
  font-size: var(--fs-l, 13px);
  cursor: pointer;
}
.scope.session {
  padding-left: 22px;
}
.scope[aria-current='true'] {
  background: var(--panel-2, #1c1d21);
  color: var(--fg, #e6e6e3);
}
.scope:disabled {
  opacity: 0.45;
  cursor: default;
}
.setting {
  display: grid;
  grid-template-columns: 9rem 1fr;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border, #2c2e34);
}
.name {
  font-size: var(--fs-l, 13px);
  display: flex;
  flex-direction: column;
}
small {
  color: var(--muted, #9c9c96);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-xs, 10px);
}
.controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.key {
  color: var(--muted, #9c9c96);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-s, 11px);
  width: 4rem;
}
.detail summary {
  cursor: pointer;
  color: var(--fg-2, #c8c8c3);
  font-size: var(--fs, 12px);
}
dl {
  display: grid;
  grid-template-columns: 12rem 1fr;
  gap: 4px 12px;
}
dt {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs, 12px);
}
dd {
  margin: 0;
  font-size: var(--fs, 12px);
  overflow-wrap: anywhere;
}
pre {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border, #2c2e34);
  border-radius: 8px;
  background: var(--panel, #17181b);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs, 12px);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.muted {
  color: var(--muted, #9c9c96);
  font-size: var(--fs-s, 11px);
}
.small {
  margin: 0;
}
.error {
  color: var(--danger, #f87171);
  margin: 0;
}
button {
  font-family: inherit;
}
.close {
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
}
</style>
