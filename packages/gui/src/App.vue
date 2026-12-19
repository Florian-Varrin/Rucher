<script setup lang="ts">
import { onMounted } from 'vue';
import Chat from './chat/Chat.vue';
import { createChat } from './chat/store.ts';
import LaunchCard from './launch/LaunchCard.vue';
import { createLauncher } from './launch/store.ts';
import Editors from './editors/Editors.vue';
import { createEditors, editorsWorkspace } from './editors/store.ts';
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
onMounted(() => void pupitre.start());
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
      <p role="status" data-testid="connection" :data-state="state.connection">
        {{ state.connection }}
      </p>
    </header>
    <p v-if="state.error" class="error" role="alert" data-testid="error">{{ state.error }}</p>
    <div class="panels">
      <div class="panel" :style="{ width: `${layout.widths.left}px` }" data-testid="panel-left">
        <Tree :pupitre="pupitre" :chat="chat" />
      </div>
      <Splitter :layout="layout" side="left" label="Resize the tree" />
      <main class="panel center" data-testid="panel-center">
        <Chat :pupitre="pupitre" :chat="chat" />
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
[data-state='closed'] {
  color: var(--danger);
}
.error {
  margin: 0;
  padding: 0.3rem 1rem;
  color: var(--danger);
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
