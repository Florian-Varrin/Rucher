<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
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
const configOpen = ref(false);
const workspace = computed(() => editorsWorkspace(state));
const paletteActions = computed(() => [
  {
    id: 'launch',
    label: 'Launch an agent',
    run: () => document.querySelector<HTMLButtonElement>('[data-testid="launch-open"]')?.click(),
  },
  {
    id: 'editors',
    label: 'Kinds and workflows',
    run: () => void editors.show(workspace.value),
  },
  { id: 'config', label: 'Config', run: () => (configOpen.value = true) },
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

onMounted(() => {
  window.addEventListener('keydown', onKey);
  void pupitre.start();
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKey);
  pupitre.stop();
});
</script>

<template>
  <div class="app">
    <header class="bar">
      <h1>Rucher</h1>
      <LaunchCard :pupitre="pupitre" :chat="chat" :launcher="launcher" />
      <button
        type="button"
        class="open-editors"
        data-testid="open-editors"
        :disabled="state.connection !== 'open'"
        @click="editors.show(editorsWorkspace(state))"
      >
        Kinds and workflows
      </button>
      <button
        type="button"
        class="open-editors"
        data-testid="open-config"
        :disabled="state.connection !== 'open'"
        @click="configOpen = true"
      >
        Config
      </button>
      <p role="status" data-testid="connection" :data-state="state.connection">
        {{ state.connection }}
      </p>
    </header>
    <p v-if="state.error" class="error" role="alert" data-testid="error">{{ state.error }}</p>
    <p v-if="state.warning" class="warning" role="status" data-testid="warning">
      {{ state.warning }}
    </p>
    <div class="panels">
      <div class="panel" :style="{ width: `${layout.widths.left}px` }" data-testid="panel-left">
        <Tree :pupitre="pupitre" :chat="chat" />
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
    <Editors v-if="editors.state.open" :editors="editors" :pupitre="state" />
    <Config
      :pupitre="pupitre"
      :open="configOpen"
      :workspace="workspace"
      @close="configOpen = false"
    />
    <Palette :open="paletteOpen" :actions="paletteActions" @close="paletteOpen = false" />
  </div>
</template>

<style>
:root {
  color-scheme: light dark;
  --bg: #fbfbfa;
  --fg: #1f2328;
  --muted: #6a737d;
  --border: #d9dcdf;
  --hover: #eef0f2;
  --selected: #e3ecf7;
  --field: #ffffff;
  --accent: #3b6fb6;
  --on-accent: #ffffff;
  --danger: #c0392b;
  --warning: #b7791f;
  --mono: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  font-family: system-ui, sans-serif;
  font-size: 14px;
  background: var(--bg);
  color: var(--fg);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1c1d1f;
    --fg: #e6e6e6;
    --muted: #9198a1;
    --border: #3a3d41;
    --hover: #2a2c2f;
    --selected: #24344a;
    --field: #232527;
    --accent: #6c9bd8;
    --on-accent: #10161e;
    --danger: #e5675a;
    --warning: #d9a441;
  }
}
html,
body,
#app {
  height: 100%;
  margin: 0;
}
</style>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.bar {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.3rem 1rem;
  border-bottom: 1px solid var(--border);
}
.bar h1 {
  margin: 0;
  margin-right: auto;
  font-size: 0.95rem;
}
.bar p {
  margin: 0;
  margin-left: auto;
  font-size: 0.8rem;
}
.open-editors {
  margin-left: 1rem;
  font-size: 0.8rem;
}
[data-state='open'] {
  color: green;
}
[data-state='closed'],
[data-state='reconnecting'] {
  color: var(--danger);
}
.error {
  margin: 0;
  padding: 0.3rem 1rem;
  color: var(--danger);
}
.warning {
  margin: 0;
  padding: 0.3rem 1rem;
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
</style>
