<script setup lang="ts">
import { CLI_UPDATE_COMMAND, type Desk } from '../desk/store.ts';

defineProps<{ desk: Desk }>();
</script>

<template>
  <div v-if="desk.state.gate" class="gate" role="alert" data-testid="version-gate">
    <template v-if="desk.state.gate.kind === 'restart'">
      <p data-testid="gate-restart">
        Server {{ desk.state.gate.server }} is older than this app.
        <template v-if="desk.state.gate.declined">It was not restarted.</template>
        <template v-else>
          Restart it?
          <template v-if="desk.state.gate.agents === null">Running agents will stop.</template>
          <template v-else
            >{{ desk.state.gate.agents }}
            {{ desk.state.gate.agents === 1 ? 'agent' : 'agents' }} will stop.</template
          >
        </template>
      </p>
      <button type="button" data-testid="gate-restart-yes" @click="desk.restartServer()">
        Restart
      </button>
      <button
        v-if="!desk.state.gate.declined"
        type="button"
        data-testid="gate-restart-no"
        @click="desk.declineRestart()"
      >
        Cancel
      </button>
    </template>
    <p v-else-if="desk.state.gate.kind === 'cli'" data-testid="gate-cli">
      The installed CLI ({{ desk.state.gate.cli }}) is older than this app
      {{ desk.state.gate.app }}: run <code>{{ CLI_UPDATE_COMMAND }}</code
      >, the app then reconnects by itself.
    </p>
    <p v-else data-testid="gate-app">
      This app {{ desk.state.gate.app }} is older than the server {{ desk.state.gate.server }}:
      update the app.
    </p>
  </div>
</template>

<style scoped>
.gate {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0.3rem 1rem;
  color: var(--warning);
  font-size: var(--fs);
}
.gate p {
  margin: 0;
}
.gate button {
  padding: 2px 10px;
}
code {
  font-family: var(--mono);
}
</style>
