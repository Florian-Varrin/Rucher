<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { type DiscussionSettlement, LATER, type Thread } from '@rucher/protocol';
import { closesPanel } from '../center/center.ts';
import QueuedMessages from '../chat/QueuedMessages.vue';
import ThreadItem from '../chat/ThreadItem.vue';
import { gutterLabel } from '../chat/gutter.ts';
import { type Chat, threadKey } from '../chat/store.ts';
import { workItems } from '../chat/thread.ts';
import { useUnread } from '../chat/unread.ts';
import NewMarker from '../chat/NewMarker.vue';
import { plannedLine } from '../triage/triage.ts';
import type { Desk } from '../desk/store.ts';
import TextEditor from '../ui/TextEditor.vue';
import { createDiscussions } from './store.ts';

// The discussion of one finding or question with its agent: its own conversation, apart from the
// agent's. It settles through the card's own answer or decision, which the agent may propose.
const props = defineProps<{
  desk: Desk;
  chat: Chat;
  session: string;
  agent: string;
  thread: number;
}>();
const emit = defineEmits<{
  back: [card: 'questions' | 'triage'];
  close: [];
  done: [line: string];
}>();
const discussions = createDiscussions(props.desk);

const target = computed(() => ({
  session: props.session,
  agent: props.agent,
  thread: props.thread,
}));
const thread = computed(() => props.chat.thread(target.value));
const messages = computed(() => workItems(thread.value.items));
const list = ref<HTMLElement | null>(null);
// The panel around the card scrolls, not the list.
const scroller = ref<HTMLElement | null>(null);
const unread = useUnread({
  seen: props.chat.seen,
  key: () => threadKey(target.value),
  thread: () => thread.value,
  items: () => messages.value,
  scroller,
  rows: () => Array.from(list.value?.querySelectorAll<HTMLElement>(':scope > .row') ?? []),
});
const { marker, fading } = unread;
watch(messages, () => unread.look(), { flush: 'post' });

function scrollParent(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current && !/auto|scroll/.test(getComputedStyle(current).overflowY)) {
    current = current.parentElement;
  }
  return current;
}

const info = ref<Thread | null>(null);
const text = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
let settling = false;
const card = computed(() => (info.value?.item === 'finding' ? 'triage' : 'questions'));

async function reload(): Promise<void> {
  try {
    const found = await discussions.find(props.session, props.agent, props.thread);
    // Settled elsewhere: the card goes on with what is left.
    if (!found && info.value) {
      if (!settling) emit('back', card.value);
    } else info.value = found ?? info.value;
  } catch (caught) {
    error.value = (caught as Error).message;
  }
}

async function run(action: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await action();
    error.value = null;
  } catch (caught) {
    error.value = (caught as Error).message;
  } finally {
    busy.value = false;
  }
}

function send(): Promise<void> {
  const typed = text.value.trim();
  if (!typed || busy.value) return Promise.resolve();
  text.value = '';
  return run(async () => {
    const failed = await props.chat.send(target.value, { to: 'thread', id: props.thread }, typed, {
      working: [],
    });
    if (failed && !text.value) text.value = typed;
  });
}

function settle(how: DiscussionSettlement): Promise<void> {
  return run(async () => {
    // The thread's own change may arrive before the result does.
    settling = true;
    try {
      const { planned } = await discussions.settle(props.session, props.thread, how);
      if (planned.length > 0) emit('done', plannedLine(planned));
      else emit('back', card.value);
    } finally {
      settling = false;
    }
  });
}

function label(index: number): string {
  return gutterLabel(messages.value[index]!, props.agent, true, false);
}

function shortcut(event: KeyboardEvent): void {
  if (closesPanel(event)) {
    event.preventDefault();
    emit('close');
  }
}

// The agent's proposal and a settlement arrive with this thread's own changes.
const unwatch = props.desk.onChanges((changes) => {
  const mine = changes.some(
    (change) =>
      change.session === props.session &&
      change.entity === 'discussion' &&
      change.id === String(props.thread),
  );
  if (mine) void reload();
});

onMounted(() => {
  scroller.value = scrollParent(list.value);
  scroller.value?.addEventListener('scroll', unread.look);
  void props.chat.open(target.value);
  void reload();
});
onUnmounted(() => {
  scroller.value?.removeEventListener('scroll', unread.look);
  unwatch();
});
</script>

<template>
  <section
    class="card"
    data-testid="thread-view"
    :aria-label="`Discussion with ${agent}`"
    :data-key="threadKey(target)"
    @keydown="shortcut"
  >
    <header class="head">
      <p class="title" data-testid="thread-title">
        <template v-if="info">
          💬 {{ info.item === 'finding' ? 'Finding' : 'Question' }} {{ info.n }}/{{ info.total }} of
          {{ agent }}
        </template>
        <template v-else>💬 Discussion with {{ agent }}</template>
      </p>
      <button type="button" data-testid="thread-back" @click="emit('back', card)">
        Back to the {{ card === 'triage' ? 'findings' : 'questions' }}
      </button>
    </header>

    <p v-if="error" class="error" role="alert" data-testid="thread-error">{{ error }}</p>

    <ol ref="list" class="messages" role="log" aria-live="polite" data-testid="thread-messages">
      <template v-for="(item, index) in messages" :key="item.id">
        <NewMarker v-if="marker?.id === item.id" :fading="fading" />
        <ThreadItem :item="item" :label="label(index)" :waiting="() => false" />
      </template>
    </ol>

    <div v-if="info?.proposal" class="proposal" data-testid="thread-proposal">
      <p>
        {{ agent }} proposes:
        <strong v-if="'answer' in info.proposal">{{ info.proposal.answer }}</strong>
        <strong v-else>
          {{ info.proposal.decision
          }}<template v-if="info.proposal.reason">: {{ info.proposal.reason }}</template>
        </strong>
      </p>
      <div class="actions">
        <button
          type="button"
          class="recommended"
          data-testid="thread-accept"
          :disabled="busy"
          @click="settle('accept')"
        >
          Accept (Recommended)
        </button>
      </div>
    </div>

    <QueuedMessages
      :messages="thread.queued"
      :name="agent"
      @withdraw="(id) => chat.withdraw(target, id)"
    />

    <form class="free" @submit.prevent="send">
      <TextEditor
        v-model="text"
        :rows="2"
        :label="`Message to ${agent}`"
        placeholder="Talk it over · Enter sends"
        testid="thread-input"
        enter-submits
        @submit="send"
      />
      <div class="actions">
        <button type="submit" data-testid="thread-send" :disabled="busy || !text.trim()">
          Send
        </button>
        <button type="button" data-testid="thread-interrupt" @click="chat.interrupt(target)">
          Stop
        </button>
        <button
          type="button"
          data-testid="thread-later"
          :disabled="busy || !info"
          title="Leave it for later; the agent goes back to the item as it was"
          @click="settle(LATER)"
        >
          Later
        </button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 100%;
  padding: 12px 16px;
  font-size: var(--fs);
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.title {
  margin: 0;
  font-family: var(--mono);
}
.messages {
  flex: 1;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
}
.new-marker {
  margin: 8px 0;
}
.proposal {
  padding: 8px;
  border: 1px solid var(--border-strong);
  background: var(--panel-2);
}
.proposal p {
  margin: 0 0 6px;
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
.error {
  margin: 0;
  color: var(--error, #c33);
}
</style>
