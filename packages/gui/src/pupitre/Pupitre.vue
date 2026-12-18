<script setup lang="ts">
import { computed } from 'vue';
import { toolTarget } from '../chat/tools.ts';
import { treeOf } from '../tree/tree.ts';
import { agentAction, type AgentView, LEGEND, mainLine, statusEmoji } from './status.ts';
import type { Pupitre } from './store.ts';

const props = defineProps<{ pupitre: Pupitre }>();
const state = props.pupitre.state;

const sessions = computed(() => treeOf(state).flatMap((workspace) => workspace.sessions));
const titles = computed(
  () => new Map(sessions.value.map((session) => [session.id, session.title])),
);
const current = computed(() =>
  sessions.value.find((session) => session.id === state.selected?.session),
);
const view = computed(() => current.value?.view ?? null);
const main = computed(() => mainLine(view.value ?? { main: null, turn: null }));

// Every session's: a pending permission holds its main whichever session is on screen.
const permissions = computed(() =>
  (state.snapshot?.runners ?? []).flatMap((runner) =>
    runner.permissions.map((permission) => ({
      ...permission,
      session: titles.value.get(runner.session) ?? runner.session,
    })),
  ),
);

function summary(input: unknown): string {
  return toolTarget(input) ?? JSON.stringify(input);
}

function select(agent: AgentView): void {
  if (current.value) props.pupitre.select({ session: current.value.id, agent: agent.name });
}
</script>

<template>
  <aside class="pupitre" data-testid="pupitre" aria-labelledby="pupitre-title">
    <header>
      <h2 id="pupitre-title">Pupitre</h2>
      <span class="session" data-testid="pupitre-session">{{ current?.title ?? '' }}</span>
    </header>

    <section v-if="permissions.length > 0" aria-labelledby="permissions-title" class="permissions">
      <h3 id="permissions-title">Permission questions</h3>
      <ul>
        <li
          v-for="permission in permissions"
          :key="permission.id"
          :data-testid="`permission-${permission.id}`"
        >
          <div class="line">
            <span class="muted">{{ permission.session }}</span>
            <code>{{ permission.tool }}: {{ summary(permission.input) }}</code>
          </div>
          <div class="buttons">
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
          </div>
        </li>
      </ul>
    </section>

    <template v-if="current">
      <section aria-labelledby="main-title">
        <h3 id="main-title">Main</h3>
        <p class="main" data-testid="main-line">
          <span aria-hidden="true">{{ main.emoji }}</span> {{ main.text }}
        </p>
      </section>

      <section aria-labelledby="waiting-title">
        <h3 id="waiting-title">Waiting on you</h3>
        <p v-if="!view?.waiting.length" class="muted">nothing</p>
        <ol v-else data-testid="waiting">
          <li
            v-for="agent in view.waiting"
            :key="agent.id"
            :data-testid="`agent-${agent.name}`"
            :data-status="agent.status"
          >
            <button
              type="button"
              class="agent"
              :aria-label="`Open ${agent.name}`"
              @click="select(agent)"
            >
              <span v-if="agent.pinned" aria-label="pinned">📌</span>
              <span aria-hidden="true">{{ statusEmoji(agent.status) }}</span>
              <span class="kind">[{{ agent.abbr }}]</span>
              <strong>{{ agent.name }}</strong>
              <span class="action">{{ agentAction(agent) }}</span>
            </button>
            <p v-if="agent.note" class="note">{{ agent.note }}</p>
          </li>
        </ol>
      </section>

      <section v-if="view?.blocked.length" aria-labelledby="blocked-title">
        <h3 id="blocked-title">Waiting on agents</h3>
        <ul data-testid="blocked">
          <li
            v-for="agent in view.blocked"
            :key="agent.id"
            :data-testid="`agent-${agent.name}`"
            :data-status="agent.status"
          >
            <button
              type="button"
              class="agent"
              :aria-label="`Open ${agent.name}`"
              @click="select(agent)"
            >
              <span aria-hidden="true">{{ statusEmoji(agent.status) }}</span>
              <span class="kind">[{{ agent.abbr }}]</span>
              <strong>{{ agent.name }}</strong>
              <span class="action">{{ agentAction(agent) }}</span>
            </button>
            <p v-if="agent.note" class="note">{{ agent.note }}</p>
          </li>
        </ul>
      </section>

      <section aria-labelledby="running-title">
        <h3 id="running-title">Running</h3>
        <p v-if="!view?.running.length" class="muted">nothing</p>
        <ul v-else data-testid="running">
          <li
            v-for="agent in view.running"
            :key="agent.id"
            :data-testid="`agent-${agent.name}`"
            :data-status="agent.status"
          >
            <button
              type="button"
              class="agent"
              :aria-label="`Open ${agent.name}`"
              @click="select(agent)"
            >
              <span aria-hidden="true">{{ statusEmoji(agent.status) }}</span>
              <span class="kind">[{{ agent.abbr }}]</span>
              <strong>{{ agent.name }}</strong>
              <span v-if="agentAction(agent)" class="action">{{ agentAction(agent) }}</span>
            </button>
            <p v-if="agent.note" class="note">{{ agent.note }}</p>
          </li>
        </ul>
      </section>
    </template>

    <footer class="legend" data-testid="legend">{{ LEGEND }}</footer>
  </aside>
</template>

<style scoped>
.pupitre {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow-y: auto;
  padding: 0 1rem;
}
header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.6rem 0;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-size: 1rem;
}
h3 {
  margin: 1rem 0 0.4rem;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
ul,
ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  padding: 0.15rem 0;
}
.muted,
.session {
  color: var(--muted);
}
.main {
  margin: 0;
}
.agent {
  all: unset;
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  width: 100%;
  cursor: pointer;
  border-radius: 4px;
}
.agent:hover {
  background: var(--hover);
}
.agent:focus-visible {
  outline: 2px solid var(--accent);
}
.kind {
  font-family: var(--mono);
  font-size: 0.8em;
  color: var(--muted);
}
.action {
  color: var(--muted);
  margin-left: auto;
  font-size: 0.85rem;
}
.note {
  margin: 0 0 0 1.6rem;
  font-size: 0.8rem;
  font-style: italic;
  color: var(--muted);
}
.permissions li {
  border: 1px solid var(--warning);
  border-radius: 6px;
  padding: 0.4rem 0.6rem;
  margin-bottom: 0.4rem;
}
.permissions .line {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.permissions code {
  font-family: var(--mono);
  overflow-wrap: anywhere;
}
.buttons {
  display: flex;
  gap: 0.4rem;
  margin-top: 0.4rem;
}
.buttons button {
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 4px;
  padding: 0.15rem 0.7rem;
  cursor: pointer;
}
.buttons button[data-testid='permission-allow'] {
  border-color: var(--accent);
}
button:focus-visible {
  outline: 2px solid var(--accent);
}
.legend {
  margin-top: auto;
  padding: 1rem 0 0.6rem;
  font-size: 0.7rem;
  color: var(--muted);
}
</style>
