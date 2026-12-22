<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { MethodResult, PendingItem } from '@rucher/protocol';
import type { Launcher } from '../launch/store.ts';
import type { Desk, Target } from '../desk/store.ts';
import ItemDock from '../item/ItemDock.vue';
import type { Series } from '../item/store.ts';
import type { References } from '../references/store.ts';
import { treeOf } from '../tree/tree.ts';
import { sessionState } from '../desk/status.ts';
import { isCompacting, runnerOf, targetRuns } from './activity.ts';
import { attachForMain } from './attach.ts';
import { type Chat, threadKey } from './store.ts';
import type { StreamMode } from './thread.ts';
import type { SlashCommand } from '../shell/slash.ts';
import ReferencesPanel from '../references/References.vue';
import ComposerPane from './ComposerPane.vue';
import ThreadPane from './ThreadPane.vue';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  launcher: Launcher;
  references: References;
  // What `/` offers on top of the harness's own commands.
  commands?: readonly SlashCommand[] | undefined;
  series?: Series | undefined;
}>();
const emit = defineEmits<{
  palette: [];
  edit: [item: PendingItem];
  detail: [item: PendingItem];
  pending: [];
}>();
const state = props.desk.state;

const session = computed(() => {
  const selected = state.selected;
  if (!selected) return null;
  for (const workspace of treeOf(state)) {
    const found = workspace.sessions.find((item) => item.id === selected.session);
    if (found) return found;
  }
  return null;
});
const agent = computed(() => {
  const name = state.selected?.agent;
  return name ? (session.value?.view?.agents.find((item) => item.name === name) ?? null) : null;
});
const target = computed<Target | null>(() =>
  session.value ? { session: session.value.id, agent: agent.value?.name ?? null } : null,
);
const sessionName = computed(() => session.value?.name ?? '');
const targetName = computed(() => agent.value?.name ?? sessionName.value);
const served = computed(() => session.value?.served === true);
const interactive = computed(() => session.value !== null && session.value.served !== true);
const summary = computed(() =>
  props.desk.state.sessions.find((item) => item.id === session.value?.id),
);
const run = computed(() => {
  if (agent.value) return agent.value.runTag;
  return session.value?.view?.runTag ?? summary.value?.runTag ?? null;
});
const archived = computed(() => session.value?.age === 'archived');
const item = computed(() => {
  const current = props.series?.state;
  return current && current.session === session.value?.id && !agent.value ? current.item : null;
});
const waiting = computed(() => (agent.value ? 0 : (session.value?.pending.length ?? 0)));
const jobTitle = (job: number) => session.value?.view?.jobs.find((one) => one.id === job)?.title;
const itemDock = ref<InstanceType<typeof ItemDock> | null>(null);
defineExpose({ focusItem: () => itemDock.value?.focus() });
const dormant = computed(() => session.value?.age === 'dormant');
const detached = computed(() => session.value?.can.resume === true);
const recipient = computed(() => (interactive.value ? sessionName.value : targetName.value));
const thread = computed(() =>
  target.value ? props.chat.threads[threadKey(target.value)] : undefined,
);
const runner = computed(() =>
  target.value ? runnerOf(state, target.value.session, target.value.agent) : undefined,
);
const permissions = computed(() => runner.value?.permissions ?? []);
// An agent's runner activity comes live with agent.status; the main's with the snapshot.
const running = computed(() =>
  target.value ? targetRuns(state, target.value.session, target.value.agent) : false,
);
watch(
  () => (session.value && target.value ? threadKey(target.value) : undefined),
  (key) => {
    if (key && target.value) {
      props.chat.thread(target.value);
      void props.chat.open(target.value);
    }
  },
  { immediate: true },
);
watch(
  () => (interactive.value && target.value ? threadKey(target.value) : null),
  () => props.chat.follow(interactive.value ? target.value : null),
  { immediate: true },
);
onUnmounted(() => props.chat.follow(null));

const compacting = computed(
  () =>
    thread.value?.compactAsked === true ||
    (target.value !== null && isCompacting(state, target.value.session, target.value.agent)),
);
const compactFocus = ref('');
const threadPane = ref<InstanceType<typeof ThreadPane> | null>(null);
const composerPane = ref<InstanceType<typeof ComposerPane> | null>(null);
const canCompact = computed(() => served.value && runner.value?.compact === true);

async function compact(): Promise<void> {
  if (!target.value) return;
  const focus = compactFocus.value.trim();
  compactFocus.value = '';
  await props.chat.compact(target.value, focus || undefined, running.value);
}

async function resume(): Promise<void> {
  if (!session.value) return;
  await props.desk.resumeSession(session.value.id);
}

const confirmTakeOver = ref(false);
const takeOverError = ref<string | null>(null);
watch(
  () => session.value?.id,
  () => {
    confirmTakeOver.value = false;
    takeOverError.value = null;
  },
);

async function takeOver(): Promise<void> {
  if (!session.value) return;
  if (!confirmTakeOver.value) {
    confirmTakeOver.value = true;
    return;
  }
  confirmTakeOver.value = false;
  await attachToServer({ session: session.value.id, agent: null }).catch(() => {});
}

async function attachToServer(written: Target): Promise<void> {
  try {
    await attachForMain(props.desk, written, () => target.value);
    takeOverError.value = null;
  } catch (error) {
    if (session.value?.id === written.session) takeOverError.value = (error as Error).message;
    throw error;
  }
}

type Popover = 'brief' | 'references' | 'menu';
const popover = ref<Popover | null>(null);
const brief = ref<MethodResult<'agent.context'> | null>(null);

watch(
  () => (state.selected?.agent ? [state.selected.session, state.selected.agent] : null),
  async (selected) => {
    brief.value = null;
    if (!selected) return;
    try {
      const loaded = await props.desk.agentContext(selected[0]!, selected[1]!);
      const current = state.selected;
      if (current?.session === selected[0] && current?.agent === selected[1]) brief.value = loaded;
    } catch {
      brief.value = null;
    }
  },
  { immediate: true },
);

function toggle(which: Popover): void {
  confirmDrop.value = false;
  popover.value = popover.value === which ? null : which;
}

function back(): void {
  if (session.value) props.desk.select({ session: session.value.id, agent: null });
}

function closePopover(event: KeyboardEvent): void {
  if (popover.value === null) return;
  event.preventDefault();
  popover.value = null;
}

function openPalette(): void {
  popover.value = null;
  emit('palette');
}

const confirmDrop = ref(false);

async function dropAgent(): Promise<void> {
  const current = target.value;
  if (!current?.agent || !served.value) return;
  if (!confirmDrop.value) {
    confirmDrop.value = true;
    return;
  }
  confirmDrop.value = false;
  popover.value = null;
  try {
    await props.desk.closeAgent(current.session, current.agent);
    back();
  } catch (error) {
    composerPane.value?.notify(String((error as Error)?.message ?? error));
  }
}

watch(
  () => (target.value ? threadKey(target.value) : null),
  () => {
    popover.value = null;
    confirmDrop.value = false;
  },
);

function setMode(mode: StreamMode): void {
  if (target.value) props.chat.setMode(target.value, mode);
}
</script>

<template>
  <section class="chat" aria-labelledby="chat-title" data-testid="chat" @keydown.esc="closePopover">
    <header>
      <slot name="lead" />
      <button
        v-if="agent"
        type="button"
        class="back"
        data-testid="chat-back"
        :title="sessionName"
        @click="back"
      >
        ← {{ sessionName }}
      </button>
      <h2 id="chat-title">
        <template v-if="session">
          <span class="target">{{ targetName }}</span>
          <span v-if="agent" class="kind">{{ agent.kind }}</span>
          <span v-if="run" class="run" data-testid="chat-run">{{ run }}</span>
          <span class="state" :class="session.activity" data-testid="chat-activity-state">{{
            sessionState(session)
          }}</span>
        </template>
        <template v-else>No session</template>
      </h2>
      <div v-if="session" class="head-tools">
        <div v-if="served && thread" class="modes" role="group" aria-label="Stream">
          <span class="label" aria-hidden="true">stream:</span>
          <button
            v-for="mode in ['messages', 'full'] as const"
            :key="mode"
            type="button"
            :aria-pressed="thread.mode === mode"
            :data-testid="`stream-${mode}`"
            @click="setMode(mode)"
          >
            {{ mode }}
          </button>
        </div>
        <div v-if="agent" class="pop">
          <button
            type="button"
            class="chip"
            :aria-expanded="popover === 'brief'"
            data-testid="agent-brief"
            @click="toggle('brief')"
          >
            brief
          </button>
          <div
            v-if="popover === 'brief'"
            class="popover wide brief"
            role="dialog"
            aria-label="Agent brief"
          >
            <p v-if="brief?.mission" data-testid="agent-mission">{{ brief.mission }}</p>
            <p v-else-if="brief?.task" data-testid="agent-mission">{{ brief.task }}</p>
            <p v-else class="muted">No brief.</p>
            <ul v-if="brief?.attachments.length" data-testid="agent-attachments">
              <li v-for="(part, index) in brief.attachments" :key="index">
                {{ part.title }}{{ part.bytes != null ? ` · ${part.bytes} B` : ''
                }}{{ part.missing ? ' · missing' : '' }}
              </li>
            </ul>
          </div>
        </div>
        <div class="pop">
          <button
            type="button"
            class="chip"
            :aria-expanded="popover === 'references'"
            data-testid="references-open"
            @click="toggle('references')"
          >
            ref · {{ references.state.references.length }}
          </button>
          <div v-show="popover === 'references'" class="popover wide">
            <ReferencesPanel :desk="desk" :references="references" :launcher="launcher" />
          </div>
        </div>
        <div class="pop">
          <button
            type="button"
            class="chip"
            aria-label="More"
            :aria-expanded="popover === 'menu'"
            data-testid="chat-menu"
            @click="toggle('menu')"
          >
            ⋯
          </button>
          <div v-show="popover === 'menu'" class="popover menu" role="menu">
            <button type="button" role="menuitem" @click="openPalette">
              Command palette <kbd>ctrl+k</kbd>
            </button>
            <button
              v-if="canCompact"
              type="button"
              role="menuitem"
              data-testid="compact"
              :aria-label="`Compact ${targetName}`"
              :disabled="state.connection !== 'open' || compacting"
              @click="compact"
            >
              {{ compacting ? 'Compacting…' : 'Compact' }}
            </button>
            <input
              v-if="canCompact"
              v-model="compactFocus"
              class="focus"
              data-testid="compact-focus"
              placeholder="Compact focus"
              aria-label="Optional compact focus"
            />
            <button
              v-if="agent && served"
              type="button"
              role="menuitem"
              class="danger"
              data-testid="drop-agent"
              @click="dropAgent"
            >
              {{ confirmDrop ? 'Confirm: drop this agent' : 'Drop this agent' }}
            </button>
          </div>
        </div>
      </div>
      <slot name="trail" />
    </header>

    <div v-if="!session" class="empty">Pick a session in the tree.</div>
    <p v-else-if="archived" class="empty" data-testid="chat-archived">
      Archived: cleaned, cannot be resumed.
    </p>
    <template v-else>
      <p v-if="interactive" class="empty" data-testid="chat-interactive">
        This session belongs to a terminal.
        <template v-if="!session.can.takeOver">
          It is attached to that terminal: the transcript is read-only here.</template
        >
        <template v-else-if="state.connection === 'open'">
          It is detached: a message moves it to the server, for good.
          <button
            type="button"
            data-testid="take-over-session"
            @click="takeOver"
            @blur="confirmTakeOver = false"
          >
            {{ confirmTakeOver ? 'Confirm: attach to the server' : 'Attach to the server' }}
          </button>
        </template>
      </p>
      <p
        v-if="interactive && takeOverError"
        class="hint"
        role="alert"
        data-testid="take-over-error"
      >
        {{ takeOverError }}
      </p>
      <p v-if="detached" class="empty" data-testid="chat-detached">
        <template v-if="dormant">Dormant: resuming brings it back. </template>
        This server session is detached.
        <button type="button" data-testid="resume-session" @click="resume">Resume</button>
      </p>
      <ThreadPane
        ref="threadPane"
        :desk="desk"
        :chat="chat"
        :target="target"
        :thread="thread"
        :target-name="targetName"
        :agent="agent !== null"
        :interactive="interactive"
        :served="served"
        :running="running"
        :permissions="permissions"
        :compacting="compacting"
        :job-title="jobTitle"
      />
      <ItemDock
        v-if="item && series"
        :key="series.state.revision"
        ref="itemDock"
        :desk="desk"
        :chat="chat"
        :series="series"
        :session="session.id"
        :item="item"
        :kept="chat.field.text"
        @edit="(one) => emit('edit', one)"
        @detail="(one) => emit('detail', one)"
      />
      <button
        v-else-if="waiting > 0"
        type="button"
        class="count"
        data-testid="waiting-counter"
        @click="emit('pending')"
      >
        {{ waiting }} waiting on you <span>· Alt+N to open</span>
      </button>
      <!-- Hidden, not removed: what is being written comes back, images included. -->
      <div v-show="!item" class="composer-pane">
        <ComposerPane
          ref="composerPane"
          :desk="desk"
          :chat="chat"
          :launcher="launcher"
          :references="references"
          :commands="commands"
          :session="session"
          :agent="agent"
          :target="target"
          :thread="thread"
          :target-name="targetName"
          :recipient="recipient"
          :interactive="interactive"
          :served="served"
          :running="running"
          :permissions="permissions"
          :compacting="compacting"
          :attach="attachToServer"
          @sent="threadPane?.followBottom()"
        />
      </div>
    </template>
  </section>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  font-size: var(--fs, 12px);
  color: var(--fg, #e6e6e3);
}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border, #2c2e34);
  background: var(--panel, #17181b);
}
h2 {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: var(--fs-l, 13px);
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.target {
  font-family: var(--mono);
}
.kind,
.state {
  font-size: var(--fs-s, 11px);
  font-weight: normal;
  color: var(--muted, #9c9c96);
}
.state.waiting {
  color: var(--warning, #f59e0b);
}
.run {
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  font-weight: normal;
  color: var(--muted, #9c9c96);
}
.back {
  all: unset;
  cursor: pointer;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  color: var(--accent, #f59e0b);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.head-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.modes {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: var(--fs-s, 11px);
}
.modes .label {
  color: var(--muted, #9c9c96);
  margin-right: 4px;
}
.modes button,
.chip {
  border: 1px solid var(--border, #2c2e34);
  background: none;
  color: var(--fg-2, #c9c9c4);
  border-radius: 4px;
  padding: 1px 7px;
  font: inherit;
  font-size: var(--fs-s, 11px);
  cursor: pointer;
}
.modes button[aria-pressed='true'],
.chip[aria-expanded='true'] {
  background: var(--panel-2, #1c1d21);
  border-color: var(--accent, #f59e0b);
  color: var(--fg, #e6e6e3);
}
.pop {
  position: relative;
}
.popover {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 5;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--panel-2, #1c1d21);
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 6px;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.5);
}
.popover.wide {
  width: 360px;
  font-family: var(--sans);
  padding: 0;
}
.brief {
  gap: 6px;
  padding: 8px;
  font-family: var(--sans);
  font-size: var(--fs, 12px);
  max-height: 50vh;
  overflow-y: auto;
}
.brief p {
  margin: 0;
  white-space: pre-wrap;
}
.brief ul {
  margin: 0;
  padding-left: 16px;
}
.brief .muted {
  color: var(--muted, #9c9c96);
}
.menu button {
  all: unset;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 4px 8px;
  border-radius: 4px;
  font-family: var(--sans);
  font-size: var(--fs, 12px);
}
.menu button:hover:not(:disabled),
.menu button:focus-visible {
  background: var(--panel, #17181b);
}
.menu button:disabled {
  opacity: 0.5;
  cursor: default;
}
.menu .danger {
  color: var(--danger, #f87171);
}
kbd {
  font-family: var(--mono);
  color: var(--muted, #9c9c96);
}
.composer-pane {
  flex: none;
}
.count {
  all: unset;
  cursor: pointer;
  padding: 4px 18px;
  color: var(--accent);
  font-weight: 500;
  font-size: var(--fs-l);
}
.count span {
  color: var(--muted);
  font-weight: 400;
  font-size: var(--fs);
}
.count:focus-visible {
  outline: 2px solid var(--focus);
}
.empty {
  padding: 2rem 1rem;
  color: var(--muted, #9c9c96);
}
.focus {
  font: inherit;
  color: inherit;
  background: var(--bg, #131417);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 4px;
  padding: 2px 6px;
}
.hint {
  margin: 0;
  padding: 0 14px;
  color: var(--danger, #f87171);
  font-size: var(--fs-s, 11px);
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
