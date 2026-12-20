<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import Chat from './chat/Chat.vue';
import { createChat } from './chat/store.ts';
import Config from './config/Config.vue';
import LaunchCard from './launch/LaunchCard.vue';
import { createLauncher } from './launch/store.ts';
import Editors from './editors/Editors.vue';
import { createEditors, editorsWorkspace } from './editors/store.ts';
import Palette from './palette/Palette.vue';
import { createLayout } from './layout/layout.ts';
import Splitter from './layout/Splitter.vue';
import { currentPlatform } from './platform/index.ts';
import Pupitre from './pupitre/Pupitre.vue';
import { createPupitre } from './pupitre/store.ts';
import References from './references/References.vue';
import { createReferences } from './references/store.ts';
import TopBar from './shell/TopBar.vue';
import { createView } from './shell/view.ts';
import Tree from './tree/Tree.vue';

const chat = createChat();
const launcher = createLauncher();
const references = createReferences();
const editors = createEditors();
const pupitre = createPupitre(currentPlatform(), {
  attach: (client) => {
    chat.attach(client);
    launcher.attach(client);
    references.attach(client);
    editors.attach(client);
  },
});
const layout = createLayout();
const state = pupitre.state;
const paletteOpen = ref(false);
const view = createView();
const workspace = computed(() => editorsWorkspace(state));
const paletteActions = computed(() => [
  {
    id: 'launch',
    label: 'Launch an agent',
    run: () => document.querySelector<HTMLButtonElement>('[data-testid="launch-open"]')?.click(),
  },
  { id: 'sessions', label: 'Sessions', run: () => view.set('sessions') },
  { id: 'editors', label: 'Types & workflows', run: () => view.set('editors') },
  { id: 'config', label: 'Config', run: () => view.set('config') },
  {
    id: 'compact',
    label: 'Compact',
    run: () => document.querySelector<HTMLButtonElement>('[data-testid="compact"]')?.click(),
  },
]);

function onKey(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key === 'k') {
    event.preventDefault();
    paletteOpen.value = !paletteOpen.value;
  }
}

watch(
  () => [view.current, state.connection] as const,
  ([current, connection]) => {
    if (current === 'editors') {
      if (connection === 'open' && !editors.state.open) void editors.show(workspace.value);
    } else if (editors.state.open) editors.hide();
  },
  { immediate: true },
);
watch(
  () => editors.state.open,
  (open) => {
    if (!open && view.current === 'editors') view.set('sessions');
  },
);

onMounted(() => {
  window.addEventListener('keydown', onKey);
  void pupitre.start();
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKey);
  view.dispose();
  pupitre.stop();
});
</script>

<template>
  <div class="app">
    <TopBar :view="view.current" :connection="state.connection" @view="view.set">
      <template #actions>
        <LaunchCard :pupitre="pupitre" :chat="chat" :launcher="launcher" />
      </template>
    </TopBar>
    <p v-if="state.error" class="error" role="alert" data-testid="error">{{ state.error }}</p>
    <p v-if="state.warning" class="warning" role="status" data-testid="warning">
      {{ state.warning }}
    </p>
    <div v-show="view.current === 'sessions'" class="panels">
      <div class="panel" :style="{ width: `${layout.widths.left}px` }" data-testid="panel-left">
        <Tree :pupitre="pupitre" :chat="chat" @palette="paletteOpen = true" />
      </div>
      <Splitter :layout="layout" side="left" label="Resize the tree" />
      <main class="panel center" data-testid="panel-center">
        <Chat :pupitre="pupitre" :chat="chat" :launcher="launcher" :references="references" />
      </main>
      <Splitter :layout="layout" side="right" label="Resize the pupitre" />
      <div class="panel" :style="{ width: `${layout.widths.right}px` }" data-testid="panel-right">
        <div class="side">
          <Pupitre :pupitre="pupitre" :chat="chat" :launcher="launcher" />
          <References :pupitre="pupitre" :references="references" />
        </div>
      </div>
    </div>
    <p
      v-if="view.current !== 'sessions' && state.connection !== 'open'"
      class="waiting"
      data-testid="view-waiting"
    >
      Waiting for the server…
    </p>
    <Editors
      v-if="view.current === 'editors' && editors.state.open"
      page
      :editors="editors"
      :pupitre="state"
    />
    <Config
      page
      :pupitre="pupitre"
      :open="view.current === 'config' && state.connection === 'open'"
      :workspace="workspace"
      @close="view.set('sessions')"
    />
    <Palette :open="paletteOpen" :actions="paletteActions" @close="paletteOpen = false" />
  </div>
</template>

<style>
:root {
  color-scheme: dark;
  --bg: #0e0f11;
  --panel: #131417;
  --panel-2: #17181b;
  --panel-3: #1c1d21;
  --border: #2c2e34;
  --border-strong: #3a3c43;
  --fg: #e6e6e3;
  --fg-2: #c9c9c4;
  --muted: #9c9c96;
  --muted-2: #85857f;
  --accent: #f59e0b;
  --on-accent: #1a1204;
  --danger: #f87171;
  --warning: #f59e0b;
  --ok: #4ade80;
  --hover: #1c1d21;
  --selected: #23242a;
  --field: #0e0f11;
  --sans: Inter, system-ui, sans-serif;
  --mono: 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  --fs-xs: 10px;
  --fs-s: 11px;
  --fs: 12px;
  --fs-l: 13px;
  font-family: var(--sans);
  font-size: var(--fs-l);
  background: var(--bg);
  color: var(--fg);
}
html,
body,
#app {
  height: 100%;
  margin: 0;
}
button,
input,
select,
textarea {
  font: inherit;
  color: inherit;
  background: var(--panel-3);
  border: 1px solid var(--border);
  border-radius: 4px;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
input,
select,
textarea {
  background: var(--field);
}
input::placeholder,
textarea::placeholder {
  color: var(--muted-2);
}
button:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 0;
}
::selection {
  background: rgb(245 158 11 / 0.3);
}
dialog {
  color: inherit;
  background: var(--panel-2);
  border: 1px solid var(--border-strong);
}
dialog::backdrop {
  background: rgb(0 0 0 / 0.55);
}
* {
  scrollbar-color: var(--border-strong) transparent;
}
</style>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.error {
  margin: 0;
  padding: 0.3rem 1rem;
  color: var(--danger);
  font-size: var(--fs);
}
.warning {
  margin: 0;
  padding: 0.3rem 1rem;
  color: var(--warning);
  font-size: var(--fs);
}
.panels {
  flex: 1;
  display: flex;
  min-height: 0;
}
.panel {
  flex: none;
  min-width: 0;
  overflow: hidden;
}
.side {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.side > :first-child {
  flex: 1;
  min-height: 0;
}
.center {
  flex: 1;
  min-width: 320px;
}
.waiting {
  margin: auto;
  color: var(--muted);
  font-size: var(--fs);
}
</style>
