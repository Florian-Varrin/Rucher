<script setup lang="ts">
import { computed } from 'vue';
import type { Pupitre } from './store.ts';

const props = defineProps<{ pupitre: Pupitre }>();
const state = props.pupitre.state;

const sessionNames = computed(() => {
  const names = new Map<string, string>();
  for (const workspace of state.snapshot?.workspaces ?? []) {
    for (const session of workspace.sessions) names.set(session.id, session.name ?? session.id);
  }
  return names;
});

const permissions = computed(() =>
  (state.snapshot?.runners ?? []).flatMap((runner) =>
    runner.permissions.map((permission) => ({
      ...permission,
      session: sessionNames.value.get(runner.session) ?? runner.session,
    })),
  ),
);

function summary(input: unknown): string {
  const command = (input as { command?: unknown } | null)?.command;
  return typeof command === 'string' ? command : JSON.stringify(input);
}
</script>

<template>
  <main class="pupitre" data-testid="pupitre" aria-labelledby="pupitre-title">
    <header>
      <h1 id="pupitre-title">Pupitre</h1>
      <p role="status" data-testid="connection" :data-state="state.connection">
        {{ state.connection }}
      </p>
    </header>
    <p v-if="state.error" role="alert" data-testid="error">{{ state.error }}</p>

    <section v-if="permissions.length > 0" aria-labelledby="permissions-title">
      <h2 id="permissions-title">Permission questions</h2>
      <ul>
        <li
          v-for="permission in permissions"
          :key="permission.id"
          :data-testid="`permission-${permission.id}`"
        >
          <span>{{ permission.session }}</span>
          <code>{{ permission.tool }}: {{ summary(permission.input) }}</code>
          <button
            type="button"
            data-testid="permission-allow"
            :aria-label="`Allow ${permission.session} ${permission.tool}: ${summary(permission.input)}`"
            @click="pupitre.resolvePermission(permission.id, 'allow')"
          >
            Allow
          </button>
          <button
            type="button"
            data-testid="permission-deny"
            :aria-label="`Deny ${permission.session} ${permission.tool}: ${summary(permission.input)}`"
            @click="pupitre.resolvePermission(permission.id, 'deny')"
          >
            Deny
          </button>
        </li>
      </ul>
    </section>

    <section
      v-for="workspace in state.snapshot?.workspaces ?? []"
      :key="workspace.workspace ?? ''"
      :aria-label="`Workspace ${workspace.workspace}`"
      :data-testid="`workspace-${workspace.workspace}`"
    >
      <h2>{{ workspace.workspace }}</h2>
      <article
        v-for="session in workspace.sessions"
        :key="session.id"
        :aria-label="`Session ${session.name ?? session.id}`"
        :data-testid="`session-${session.name ?? session.id}`"
      >
        <h3>
          {{ session.name ?? session.id }}
          <small>{{ session.interface }} · {{ session.turn ?? session.status }}</small>
        </h3>
        <p v-if="session.main" data-testid="main-line">{{ session.main.text }}</p>

        <ul v-if="session.agents.length > 0" aria-label="Agents">
          <li
            v-for="agent in session.agents"
            :key="agent.id"
            :data-testid="`agent-${agent.name}`"
            :data-status="agent.status"
          >
            <strong>{{ agent.name }}</strong>
            <span class="kind">{{ agent.abbr }}</span>
            <span class="action">{{ agent.action }}</span>
            <span v-if="agent.note" class="note">{{ agent.note }}</span>
          </li>
        </ul>
      </article>
    </section>
  </main>
</template>

<style scoped>
.pupitre {
  font-family: system-ui, sans-serif;
  max-width: 60rem;
  margin: 0 auto;
  padding: 1rem;
}
header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
[data-state='open'] {
  color: green;
}
[data-state='closed'] {
  color: crimson;
}
article {
  border: 1px solid #ccc;
  border-radius: 6px;
  padding: 0.5rem 1rem;
  margin-bottom: 1rem;
}
li {
  display: flex;
  gap: 0.75rem;
  align-items: baseline;
  padding: 0.25rem 0;
}
.kind {
  font-family: monospace;
  opacity: 0.7;
}
.note {
  font-style: italic;
  opacity: 0.8;
}
button:focus-visible {
  outline: 2px solid royalblue;
}
</style>
