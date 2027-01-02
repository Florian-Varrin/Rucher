<script setup lang="ts">
import type { RoomCommand, RoomHeavy, RoomWait } from '@rucher/protocol';
import { computed, ref } from 'vue';
import { visible } from '../chat/tools.ts';
import StartNow from '../desk/StartNow.vue';
import type { Desk } from '../desk/store.ts';
import { treeOf } from '../tree/tree.ts';
import { holderUse, type Machine, useLines } from './machine.ts';
import { createNotice } from './notice.ts';
import RoomBar from './RoomBar.vue';

const props = defineProps<{ desk: Desk; machine: Machine }>();
const emit = defineEmits<{ close: []; maximum: [] }>();

const room = computed(() => props.desk.state.snapshot!.room!);
const connected = computed(() => props.desk.state.connection === 'open');
const use = computed(() => (connected.value ? props.machine.state.use : undefined));
const lines = computed(() => (use.value ? useLines(use.value) : []));
// Why no line shows.
const unread = computed(() => {
  if (!connected.value) return 'Not connected.';
  if (props.machine.state.failed) return 'Could not be read.';
  return use.value ? 'Not measured.' : 'Reading…';
});

const title = ref<HTMLElement | null>(null);

interface Row {
  key: string;
  name: string;
  command: boolean;
  share?: number | undefined;
  heavy?: RoomHeavy | undefined;
}

const nameOf = (session: { id: string; name: string | null } | undefined) =>
  session && (session.name ?? session.id.slice(0, 8));

const holders = computed(() => {
  const { agents, commands } = room.value;
  const rows: (Row & { detail: string })[] = [
    ...agents.map((agent) => {
      const used = use.value?.agents.find(({ id }) => id === agent.id);
      return {
        key: `agent-${agent.id}`,
        name: agent.name ?? `agent ${agent.id}`,
        command: false,
        share: agent.share,
        heavy: agent.heavy,
        detail: [nameOf(agent.session), used && holderUse(used)].filter(Boolean).join(' · '),
      };
    }),
    ...commands
      .filter(({ state }) => state === 'running')
      .map((command) => {
        const used = use.value?.commands.find(({ id }) => id === command.id);
        const session = nameOf(command.session);
        const owner = command.agent ? `for ${command.agent.name}` : undefined;
        const whose = command.check ? (command.whose ?? owner) : owner;
        return {
          key: `command-${command.id}`,
          name: visible(command.command),
          command: true,
          share: command.share,
          heavy: command.heavy,
          detail: [whose, whose ? session : `for ${session}`, used && holderUse(used)]
            .filter(Boolean)
            .join(' · '),
        };
      }),
  ];
  return rows.toSorted((a, b) => (b.share ?? 0) - (a.share ?? 0));
});

// The server puts the offer of a forced start on the agent's view.
function offerFor({ name, session }: RoomWait) {
  const view = treeOf(props.desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find(({ id }) => id === session?.id)?.view;
  const question = view?.agents.find((agent) => agent.name === name)?.forceStart?.question;
  return question ? { session: session!.id, agent: name!, question } : undefined;
}

const waiting = computed(() => [
  ...room.value.waits.map((wait) => ({
    key: `agent-${wait.id}`,
    name: wait.name ?? `agent ${wait.id}`,
    command: false,
    share: wait.share,
    heavy: wait.heavy,
    detail: [nameOf(wait.session), wait.text].filter(Boolean).join(' · '),
    offer: offerFor(wait),
    held: undefined as RoomCommand | undefined,
  })),
  ...room.value.commands
    .filter(({ state }) => state === 'waiting')
    .map((command) => ({
      key: `command-${command.id}`,
      name: visible(command.command),
      command: true,
      share: command.share,
      heavy: command.heavy,
      detail: command.wait
        ? [
            nameOf(command.session),
            command.check ? command.whose : command.agent?.name,
            command.wait,
          ]
            .filter(Boolean)
            .join(' · ')
        : command.text,
      offer: undefined,
      held: command,
    })),
]);

const starting = ref(new Set<string>());
const told = createNotice();

async function start(key: string, gesture: () => Promise<string[]>): Promise<void> {
  starting.value.add(key);
  try {
    const said = await gesture();
    if (said.length > 0) told.show(said.join(' · '));
    await props.desk.refresh();
  } catch (error) {
    told.show((error as Error).message);
  } finally {
    starting.value.delete(key);
  }
}
</script>

<template>
  <div class="details">
    <header>
      <h2 id="machine-title" ref="title" tabindex="-1">Room on this machine</h2>
      <button type="button" data-testid="machine-close" @click="emit('close')">Close</button>
    </header>
    <RoomBar
      v-if="room.shares"
      class="big"
      :shares="room.shares"
      :tight="room.gauge?.state !== 'normal'"
    />
    <p data-testid="machine-room">{{ room.text }}</p>
    <p v-if="room.reduced" class="muted" data-testid="machine-reduced">{{ room.reduced.text }}</p>

    <section aria-labelledby="machine-use-title" data-testid="machine-use">
      <h3 id="machine-use-title">Really in use now</h3>
      <div v-for="line in lines" :key="line.label" class="use">
        <span>{{ line.label }}</span>
        <span class="use-track" aria-hidden="true">
          <i class="rucher" :style="{ flexGrow: line.rucher }" />
          <i class="others" :style="{ flexGrow: line.others }" />
          <i :style="{ flexGrow: line.rest }" />
        </span>
        <span class="amount">{{ line.text }}</span>
        <span v-if="line.split" class="split">{{ line.split }}</span>
      </div>
      <p v-if="lines.length === 0" class="muted">
        {{ unread }}
      </p>
      <p v-else-if="lines.some((line) => line.split)" class="legend" aria-hidden="true">
        <span class="key rucher" /> Rucher <span class="key others" /> other programs
      </p>
    </section>

    <section aria-labelledby="machine-holders-title" data-testid="machine-holders">
      <h3 id="machine-holders-title">Reserved by</h3>
      <p v-if="holders.length === 0" class="muted">Nothing reserves room.</p>
      <ul v-else>
        <li v-for="row in holders" :key="row.key" :data-testid="`holder-${row.key}`">
          <div class="who">
            <span class="line">
              <span class="name" :class="{ command: row.command }">{{ row.name }}</span>
              <span v-if="row.heavy" class="tag" :title="row.heavy.reason">{{
                row.heavy.word
              }}</span>
            </span>
            <span class="detail">{{ row.detail }}</span>
          </div>
          <span v-if="row.share !== undefined" class="share">
            <span class="mini" aria-hidden="true"><i :style="{ width: `${row.share}%` }" /></span>
            <span class="percent">{{ row.share }}%</span>
          </span>
        </li>
      </ul>
    </section>

    <section
      v-if="waiting.length > 0"
      aria-labelledby="machine-waiting-title"
      data-testid="machine-waiting"
    >
      <h3 id="machine-waiting-title">Waiting for room</h3>
      <ul>
        <li v-for="row in waiting" :key="row.key" :data-testid="`waiting-${row.key}`">
          <div class="who">
            <span class="line">
              <span class="name" :class="{ command: row.command }">{{ row.name }}</span>
              <span v-if="row.heavy" class="tag" :title="row.heavy.reason">{{
                row.heavy.word
              }}</span>
            </span>
            <span class="detail">{{ row.detail }}</span>
            <template v-if="connected && !starting.has(row.key)">
              <StartNow
                v-if="row.offer"
                :id="`room-${row.name}`"
                :name="row.name"
                :question="row.offer.question"
                :home="title"
                @start="start(row.key, () => desk.stops.startNow(row.offer!))"
              />
              <StartNow
                v-else-if="row.held?.forceStart"
                :id="`room-${row.held.id}`"
                :name="row.name"
                :question="row.held.forceStart.question"
                :home="title"
                @start="start(row.key, () => desk.stops.startCommand(row.held!.id))"
              />
            </template>
          </div>
          <span v-if="row.share !== undefined" class="share">
            <span class="mini need" aria-hidden="true">
              <i :style="{ width: `${row.share}%` }" />
            </span>
            <span class="percent">{{ row.share }}%</span>
          </span>
        </li>
      </ul>
    </section>
    <p v-if="told.state.text" class="told" role="status" data-testid="machine-told">
      {{ told.state.text }}
    </p>

    <section>
      <button type="button" data-testid="machine-maximum" @click="emit('maximum')">
        Change the maximum…
      </button>
    </section>
  </div>
</template>

<style scoped>
.details {
  padding: 16px 20px;
  font-size: var(--fs);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
h2 {
  margin: 0;
  font-size: var(--fs-title);
}
h2:focus {
  outline: none;
}
h3 {
  margin: 0 0 6px;
  font-size: var(--fs-l);
}
p {
  margin: 4px 0 0;
}
.muted,
.detail,
.split,
.legend {
  color: var(--muted);
}
.big {
  height: 14px;
  margin-top: 12px;
}
section {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-strong);
}
button {
  padding: 4px 10px;
  border-color: var(--border-strong);
  border-radius: 8px;
}
button:hover {
  background: var(--selected);
}
.use {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) 124px;
  align-items: center;
  column-gap: 12px;
  margin-top: 6px;
}
.amount {
  text-align: right;
}
.use-track {
  display: flex;
  height: 6px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--border-strong);
}
.use-track i {
  flex-basis: 0;
}
.split {
  grid-column: 2 / -1;
}
.rucher {
  background: var(--focus);
}
.others {
  background: #4d6787;
}
.key {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin: 0 4px 0 8px;
  border-radius: 2px;
}
.key:first-child {
  margin-left: 0;
}
ul {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.who {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.line {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.name {
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.command {
  font-family: var(--mono);
  font-weight: 400;
}
.detail {
  overflow-wrap: anywhere;
}
.tag {
  flex: none;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--border-strong);
}
.share {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  width: 120px;
}
.percent {
  min-width: 4ch;
  text-align: right;
}
.mini {
  flex: 1;
  height: 8px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--border);
}
.mini i {
  display: block;
  height: 100%;
  background: var(--fg-2);
}
.need i {
  box-sizing: border-box;
  border: 1px dashed var(--muted);
  border-radius: 4px;
  background: none;
}
.told {
  margin-top: 8px;
  color: var(--warning);
}
@media (max-width: 480px) {
  .share {
    width: 84px;
  }
}
</style>
