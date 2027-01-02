<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { PendingItem } from '@rucher/protocol';
import type { Launcher } from '../launch/store.ts';
import type { Desk, Target } from '../desk/store.ts';
import ItemDock from '../item/ItemDock.vue';
import type { Series } from '../item/store.ts';
import type { Modal } from '../modal/store.ts';
import type { References } from '../references/store.ts';
import { treeOf } from '../tree/tree.ts';
import { isCompacting, runnerOf, targetRuns } from './activity.ts';
import { attachForMain } from './attach.ts';
import { focusComposer } from './focus.ts';
import { type Chat, threadKey } from './store.ts';
import type { Registry } from '../shell/actions.ts';
import type { CommandHost } from '../shell/commands.ts';
import ReferencesWindow from '../references/References.vue';
import ComposerPane from './ComposerPane.vue';
import ThreadPane from './ThreadPane.vue';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  launcher: Launcher;
  references: References;
  // What `/` offers on top of the harness's own commands.
  actions?: Registry<CommandHost> | undefined;
  series?: Series | undefined;
  modal?: Modal | undefined;
  // A plan edit not saved yet, whose modal is closed.
  unsaved?: string | undefined;
  // The open item's plan has an unsaved edit.
  unsavedItem?: 'here' | 'elsewhere' | undefined;
}>();
const emit = defineEmits<{
  edit: [item: PendingItem];
  detail: [item: PendingItem];
  pending: [];
  plan: [];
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
const target = computed<Target | null>(() =>
  session.value ? { session: session.value.id, agent: null } : null,
);
const sessionName = computed(() => session.value?.name ?? '');
const served = computed(() => session.value?.served === true);
const interactive = computed(() => session.value !== null && session.value.served !== true);
const archived = computed(() => session.value?.age === 'archived');
const item = computed(() => {
  const current = props.series?.state;
  return current && current.session === session.value?.id ? current.item : null;
});
const waiting = computed(() => session.value?.entries.length ?? 0);
const itemDock = ref<InstanceType<typeof ItemDock> | null>(null);
const dormant = computed(() => session.value?.age === 'dormant');
const detached = computed(() => session.value?.can.resume === true);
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
const threadPane = ref<InstanceType<typeof ThreadPane> | null>(null);
const composerPane = ref<InstanceType<typeof ComposerPane> | null>(null);
const references = ref<InstanceType<typeof ReferencesWindow> | null>(null);

// What was pressed is about to go, and the focus with it.
function refocus(): void {
  if (item.value) itemDock.value?.focus();
  else void focusComposer();
}

function stop(): void {
  if (!target.value) return;
  void props.chat.interrupt(target.value);
  refocus();
}

async function resume(): Promise<void> {
  if (!session.value) return;
  refocus();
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
  refocus();
  await attachToServer({ session: session.value.id, agent: null }).catch(() => {});
}

async function attachToServer(written: Target): Promise<void> {
  try {
    await attachForMain(props.desk, written);
    takeOverError.value = null;
  } catch (error) {
    if (session.value?.id === written.session) takeOverError.value = (error as Error).message;
    throw error;
  }
}

defineExpose({
  focusItem: () => itemDock.value?.focus(),
  openReferences: () => references.value?.open(),
  referencesOpen: computed(() => references.value?.shown === true),
  canPickImages: computed(() => !item.value && composerPane.value?.canPickImages === true),
  pickImages: () => composerPane.value?.pickImages(),
  attach: () => (target.value ? attachToServer(target.value).catch(() => {}) : undefined),
});
</script>

<template>
  <section class="chat" aria-labelledby="chat-title" data-testid="chat">
    <header>
      <slot name="lead" />
      <h2 id="chat-title" class="sr">{{ session ? sessionName : 'No session' }}</h2>
      <slot name="trail" />
    </header>

    <ReferencesWindow
      ref="references"
      :desk="desk"
      :references="props.references"
      :launcher="launcher"
    />
    <div v-if="!session" class="empty">Pick a session in the tree.</div>
    <p v-else-if="archived" class="empty" data-testid="chat-archived">
      Archived: cleaned, cannot be resumed.
    </p>
    <template v-else>
      <ThreadPane
        ref="threadPane"
        :desk="desk"
        :chat="chat"
        :target="target"
        :thread="thread"
        :target-name="sessionName"
        :agent="false"
        :interactive="interactive"
        :served="served"
        :running="running"
        :permissions="permissions"
        :compacting="compacting"
        @stop="stop"
      />
      <p
        v-if="interactive && takeOverError"
        class="hint"
        role="alert"
        title="Click to dismiss"
        data-testid="take-over-error"
        @click="takeOverError = null"
      >
        {{ takeOverError }}
      </p>
      <p v-if="interactive" class="detached" data-testid="chat-interactive">
        <template v-if="!session.can.takeOver">In a terminal · read-only</template>
        <template v-else>
          Detached · a message moves it here
          <template v-if="state.connection === 'open'">
            ·
            <button
              type="button"
              data-testid="take-over-session"
              @click="takeOver"
              @blur="confirmTakeOver = false"
            >
              {{ confirmTakeOver ? 'Confirm: attach to the server' : 'Attach' }}
            </button>
          </template>
        </template>
      </p>
      <p v-if="detached" class="detached" data-testid="chat-detached">
        {{ dormant ? 'Dormant' : 'Detached' }} ·
        <button type="button" data-testid="resume-session" @click="resume">Resume</button>
      </p>
      <p v-if="item && series && chat.field.text" class="kept" data-testid="item-kept">
        Your text is kept: “{{ chat.field.text }}”
      </p>
      <ItemDock
        :unsaved="unsavedItem"
        v-if="item && series"
        :key="series.state.revision"
        ref="itemDock"
        class="item-column"
        :desk="desk"
        :chat="chat"
        :series="series"
        :session="session.id"
        :item="item"
        :modal="modal"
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
        {{ waiting }} waiting on you <span>Alt+N to open</span>
      </button>
      <button
        v-if="!item && unsaved"
        type="button"
        class="count"
        data-testid="unsaved-plan"
        @click="emit('plan')"
      >
        Unsaved plan edit of {{ unsaved }} <span>Ctrl+O to reopen</span>
      </button>
      <!-- Hidden, not removed: what is being written comes back, images included. -->
      <div v-show="!item" class="composer-pane">
        <ComposerPane
          ref="composerPane"
          :desk="desk"
          :chat="chat"
          :launcher="launcher"
          :references="props.references"
          :actions="actions"
          :session="session"
          :target="target"
          :thread="thread"
          :target-name="sessionName"
          :recipient="sessionName"
          :interactive="interactive"
          :served="served"
          :running="running"
          :item-open="item !== null"
          :guarded="series?.guarded"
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
  font-size: var(--fs);
  color: var(--fg);
}
header {
  display: flex;
  justify-content: space-between;
  padding: 10px 10px 0;
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.chat > .item-column,
.count,
.detached,
.hint,
.kept,
.composer-pane {
  width: min(var(--column) - 2 * var(--column-pad), 100% - 2 * var(--column-pad));
  margin-inline: auto;
}
.chat > .item-column {
  box-sizing: border-box;
}
.chat:has(.with-plan) > :deep(.thread) {
  flex: 0 1 auto;
  max-height: 2.8rem;
}
.composer-pane {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px 0 10px;
}
.count {
  box-sizing: border-box;
  padding: 4px 0;
  border: 0;
  background: none;
  text-align: left;
  color: var(--accent);
  font-weight: 500;
  font-size: var(--fs-xl);
}
.count span {
  margin-left: 6px;
  color: var(--muted);
  font-weight: 400;
  font-size: var(--fs);
}
.count:focus-visible {
  outline: 2px solid var(--focus);
}
.kept {
  flex: none;
  margin-block: 8px 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
}
.empty {
  flex: 1;
  padding: 2rem 1rem;
  text-align: center;
  color: var(--muted);
}
.detached {
  flex: none;
  height: 32px;
  margin-block: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 32px;
  color: var(--muted);
}
.detached button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
}
.hint {
  margin-block: 0;
  color: var(--danger);
  font-size: var(--fs-s);
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
