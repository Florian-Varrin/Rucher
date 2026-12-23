<script setup lang="ts">
import type { PendingItem, PendingOption } from '@rucher/protocol';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUpdated,
  provide,
  ref,
  watch,
} from 'vue';
import { targetRuns } from '../chat/activity.ts';
import { FOLDS, threadFolds, useKeptSelection } from '../chat/folds.ts';
import { gutterLabel } from '../chat/gutter.ts';
import QueuedMessages from '../chat/QueuedMessages.vue';
import { type Chat, threadKey } from '../chat/store.ts';
import { workItems } from '../chat/thread.ts';
import ThreadItem from '../chat/ThreadItem.vue';
import { lineParts, visible } from '../chat/tools.ts';
import type { Desk } from '../desk/store.ts';
import { isTyping } from '../shell/commands.ts';
import TextEditor from '../ui/TextEditor.vue';
import OptionList from './OptionList.vue';
import QuestionForm from './QuestionForm.vue';
import { heldCall } from './raw.ts';
import { cutBelow, optionRows } from './rows.ts';
import { asksForm, digitRow, isHeldPick, recommendedRow } from './series.ts';
import { CHANGED_NOTICE, GONE_NOTICE, type Series } from './store.ts';

// One waiting item, in place of the composer: what the server says of it and what it offers.
const props = defineProps<{
  desk: Desk;
  chat: Chat;
  series: Series;
  session: string;
  item: PendingItem;
  // The plan this item is about has an edit neither saved nor discarded.
  unsaved?: 'here' | 'elsewhere' | undefined;
}>();
const emit = defineEmits<{ edit: [item: PendingItem]; detail: [item: PendingItem] }>();
const state = props.series.state;

const root = ref<HTMLElement | null>(null);
const field = ref<InstanceType<typeof TextEditor> | null>(null);
const rows = computed(() => optionRows(props.item));
const form = computed(() => asksForm(props.item));
const held = computed(() =>
  props.item.detail?.type === 'raw'
    ? heldCall(props.item.text, props.item.detail.text)
    : { text: visible(props.item.text), raw: null },
);
const active = computed({
  get: () => {
    const at = rows.value.findIndex((row) => row.id === state.option);
    return at < 0 ? recommendedRow(rows.value) : at;
  },
  set: (index: number) => {
    state.option = rows.value[index]?.id ?? state.option;
  },
});
const asking = ref<PendingOption | null>(null);
const options = ref<InstanceType<typeof OptionList> | null>(null);
const position = computed(() => state.ids.indexOf(props.item.id) + 1);
const locked = computed(() => state.busy || state.frozen !== null);
const describedBy = computed(() => (props.item.note ? 'item-text item-note' : 'item-text'));
const written = computed({
  get: () => props.series.textOf(props.item.id),
  set: (text: string) => props.series.write(props.item.id, text),
});

function fieldValue(ask: PendingOption['ask'][number]): string {
  const typed = props.series.fieldOf(props.item.id, asking.value!.id, ask.field);
  return typed ?? ask.value ?? '';
}

function writeField(field: string, value: string): void {
  props.series.writeField(props.item.id, asking.value!.id, field, value);
}

const target = computed(() =>
  props.item.thread && props.item.agent
    ? { session: props.session, agent: props.item.agent, thread: props.item.thread.id }
    : null,
);
const thread = computed(() => (target.value ? props.chat.thread(target.value) : null));
const messages = computed(() => (thread.value ? workItems(thread.value.items) : []));
provide(FOLDS, () => threadFolds(target.value ? threadKey(target.value) : ''));
useKeptSelection(() => root.value);
watch(
  () => (target.value ? threadKey(target.value) : null),
  () => {
    if (target.value) void props.chat.open(target.value);
  },
  { immediate: true },
);
const discussing = computed(
  () => target.value !== null && targetRuns(props.desk.state, props.session, props.item.agent),
);

function focus(): void {
  root.value?.focus();
}

// A button that gets disabled drops the focus, and the next keys would go to the app.
watch(
  () => state.frozen,
  () =>
    void nextTick(() => {
      if (!root.value?.contains(document.activeElement)) focus();
    }),
);
onMounted(() => {
  if (!form.value) void nextTick(focus);
});

// Approving would freeze the plan without the edit.
const waits = (option: PendingOption): boolean =>
  props.unsaved !== undefined && (option.role === 'act' || option.role === 'edit');

function pick(index: number): void {
  const row = rows.value[index];
  if (!row || locked.value || Date.now() < state.armedAt) return;
  active.value = index;
  if (waits(row.option)) return;
  if (row.option.role === 'edit') emit('edit', props.item);
  else if (row.option.ask.length > 0) {
    asking.value = row.option;
    void nextTick(() => {
      const first = root.value?.querySelector<HTMLElement>('[data-ask]');
      (first?.querySelector<HTMLElement>('.cm-content') ?? first)?.focus();
    });
  } else void props.series.reply({ option: row.id });
}

const asked = computed(() => asking.value?.ask.every((ask) => fieldValue(ask).trim()) ?? false);

function sendAsked(): void {
  const option = asking.value;
  if (!option || !asked.value || waits(option)) return;
  const fields = Object.fromEntries(option.ask.map((ask) => [ask.field, fieldValue(ask).trim()]));
  void props.series.reply({ option: option.id, fields });
}

function sendText(): void {
  const text = written.value.trim();
  if (text) void props.series.reply({ text });
}

function back(): void {
  asking.value = null;
  void nextTick(focus);
}

function move(delta: number): void {
  const count = rows.value.length;
  if (count === 0) return;
  active.value = (active.value + delta + count) % count;
  options.value?.focus();
}

const about = ref<HTMLElement | null>(null);
const overflows = ref(false);
const atEnd = ref(false);

const choices = ref<HTMLElement | null>(null);
const cut = ref(false);
const below = ref(0);

function measureChoices(): void {
  // The form scrolls its questions itself.
  const list = choices.value?.querySelector('.questions') ?? choices.value;
  if (!list) return;
  cut.value = list.scrollHeight > list.clientHeight + 1;
  const bottoms = [...list.querySelectorAll('li, fieldset')].map(
    (row) => row.getBoundingClientRect().bottom,
  );
  below.value = cutBelow(bottoms, list.getBoundingClientRect().bottom);
}

function measure(): void {
  measureChoices();
  const box = about.value;
  if (!box) return;
  overflows.value = box.scrollHeight > box.clientHeight + 1;
  atEnd.value = box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
}

let resized: ResizeObserver | null = null;
onMounted(() => {
  resized = new ResizeObserver(() => {
    measure();
    options.value?.reveal();
  });
  resized.observe(about.value!);
  resized.observe(choices.value!);
});
onUpdated(() => void nextTick(measure));
onBeforeUnmount(() => resized?.disconnect());

// Before the field, which would move its cursor with them.
function page(event: KeyboardEvent): void {
  const down = event.key === 'PageDown';
  if (!about.value || (!down && event.key !== 'PageUp')) return;
  event.preventDefault();
  event.stopPropagation();
  const step = Math.max(about.value.clientHeight - 32, 32);
  about.value.scrollTop += down ? step : -step;
}

function keydown(event: KeyboardEvent): void {
  const key = event.key;
  if (event.ctrlKey || event.metaKey) {
    // Neither the browser's save nor a steer: there is no message here.
    if (key.toLowerCase() === 's' || key === 'Enter') event.preventDefault();
    return;
  }
  if (event.altKey || event.isComposing) return;
  if (key === 'Escape') {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (asking.value) back();
    else props.series.leave();
    return;
  }
  const element = event.target as HTMLElement;
  if (isTyping(element) || asking.value || form.value) return;
  if (isHeldPick(event)) {
    event.preventDefault();
    return;
  }
  const digit = digitRow(event);
  const button = element.tagName === 'BUTTON';
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault();
    move(key === 'ArrowDown' ? 1 : -1);
  } else if (digit !== null) {
    event.preventDefault();
    if (digit < rows.value.length) active.value = digit;
    options.value?.focus();
  } else if (key === 'Enter' && !button) {
    event.preventDefault();
    pick(active.value);
  } else if (key === 'Tab' && !event.shiftKey && field.value) {
    event.preventDefault();
    field.value.focus();
  } else if (key.length === 1 && key !== ' ' && field.value) {
    event.preventDefault();
    field.value.type(key);
  }
}

defineExpose({ focus });
</script>

<template>
  <section
    ref="root"
    class="dock"
    tabindex="-1"
    :aria-label="item.title"
    :aria-describedby="describedBy"
    data-testid="item-dock"
    :data-item="item.id"
    :data-type="item.type"
    @keydown="keydown"
    @keydown.capture="page"
  >
    <header>
      <span class="title"
        ><span v-if="item.job" class="job">{{ item.job.title }} · </span>{{ item.title }}</span
      >
      <span class="position" data-testid="item-position"
        >{{ position }} of {{ state.ids.length }}</span
      >
    </header>
    <div ref="about" class="about" @scroll="measure">
      <p id="item-text" class="text" data-testid="item-text">
        <template v-for="(part, index) in lineParts(held.text)" :key="index"
          ><code v-if="part.code">{{ part.text }}</code
          ><template v-else>{{ part.text }}</template></template
        >
      </p>
      <p v-if="item.note" id="item-note" class="note wrap" data-testid="item-note">
        {{ visible(item.note) }}
      </p>
      <pre v-if="held.raw" data-testid="item-raw">{{ held.raw }}</pre>

      <div v-if="target && thread" class="thread" data-testid="item-thread">
        <ol role="log" aria-live="polite">
          <ThreadItem
            v-for="(message, index) in messages"
            :key="message.id"
            :item="message"
            :label="gutterLabel(messages[index]!, item.agent!, true, false)"
            :waiting="() => false"
          />
        </ol>
        <QueuedMessages
          :messages="thread.queued"
          :name="item.agent!"
          @withdraw="(id) => chat.withdraw(target!, id)"
        />
        <p v-if="item.thread?.proposal" data-testid="item-proposal">
          {{ item.agent }} proposes: <strong>{{ item.thread.proposal }}</strong>
        </p>
        <button
          v-if="discussing"
          type="button"
          class="link"
          data-testid="item-stop"
          @click="chat.interrupt(target)"
        >
          Stop {{ item.agent }}
        </button>
      </div>
    </div>

    <p v-if="overflows" class="hint more" :class="{ end: atEnd }" data-testid="item-more">
      PgDn for more
    </p>
    <div ref="choices" class="choices" @scroll.capture="measureChoices">
      <QuestionForm
        v-if="form"
        :questions="item.question!.questions"
        :options="item.options.filter((option) => option.role !== 'act')"
        :disabled="locked"
        :picks="series.picksOf(item.id)"
        :free="series.freeOf(item.id)"
        @toggle="(question, labels) => series.pickAnswer(item.id, question, labels)"
        @write="(question, text) => series.writeFree(item.id, question, text)"
        @answer="(answers) => series.reply({ answers })"
        @pick="(option) => series.reply({ option })"
      />
      <form v-else-if="asking" class="ask" data-testid="item-ask" @submit.prevent="sendAsked">
        <p>{{ asking.label }}</p>
        <label v-for="ask in asking.ask" :key="ask.field">
          <span>{{ ask.label }}</span>
          <select
            v-if="ask.choices"
            :value="fieldValue(ask)"
            @change="writeField(ask.field, ($event.target as HTMLSelectElement).value)"
            data-ask
            :data-testid="`ask-${ask.field}`"
          >
            <option value="" disabled>Pick one</option>
            <option v-for="choice in ask.choices" :key="choice" :value="choice">
              {{ choice }}
            </option>
          </select>
          <div v-else data-ask>
            <TextEditor
              :model-value="fieldValue(ask)"
              @update:model-value="(value) => writeField(ask.field, value)"
              :label="ask.label"
              :testid="`ask-${ask.field}`"
              enter-submits
              enter-only
              @submit="sendAsked"
            />
          </div>
        </label>
        <div class="buttons">
          <button type="submit" data-testid="ask-send" :disabled="locked || !asked">Send</button>
          <button type="button" data-testid="ask-back" @click="back">Back</button>
        </div>
      </form>
      <OptionList
        v-else
        ref="options"
        :rows="rows"
        :active="active"
        :disabled="locked"
        @pick="pick"
        @select="(index) => (active = index)"
      />
    </div>

    <p v-if="cut" class="hint more" :class="{ end: below === 0 }" data-testid="item-below">
      {{ form ? 'More below' : `${below} more · ↓` }}
    </p>

    <div v-if="item.freeText && !form && !asking" class="free">
      <span aria-hidden="true">›</span>
      <TextEditor
        ref="field"
        v-model="written"
        :rows="1"
        :label="item.freeText"
        placeholder="or type your answer"
        testid="item-text-field"
        enter-submits
        enter-only
        @submit="sendText"
      />
    </div>

    <p v-if="unsaved" class="stale" role="alert" data-testid="item-unsaved">
      Unsaved edit of this plan<template v-if="unsaved === 'elsewhere'"> in another window</template
      >: approving waits until it is saved or discarded · Ctrl+O
    </p>
    <p v-if="state.error" class="error" role="alert" data-testid="item-error">{{ state.error }}</p>
    <p v-if="state.frozen" class="stale" role="alert" data-testid="item-stale">
      {{ state.frozen === 'gone' ? GONE_NOTICE : CHANGED_NOTICE }}
      <template v-if="state.frozen === 'gone' && written.trim()">
        Your text goes to the drafts when you move on.
      </template>
    </p>
    <p class="hint">
      <template v-if="form">Space to select · Enter to answer ·</template>
      <template v-else>Enter to select ·</template>
      <template v-if="item.detail && item.detail.type !== 'raw'">
        <button type="button" data-testid="item-detail" @click="emit('detail', item)">
          Ctrl+O to read
        </button>
        ·
      </template>
      Esc to go back
    </p>
  </section>
</template>

<style scoped>
.dock {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 80%;
  margin-block: 8px 10px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px 18px 14px;
  border: 1px solid #8a6420;
  border-radius: 14px;
  background: var(--panel-2);
  font-size: var(--fs-xl);
}
.dock > * {
  flex: none;
}
/* What is read gives way first, then many options: the field and the hints always show. */
.about,
.choices {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}
.about {
  flex: 0 100 auto;
  min-height: 3.5rem;
}
.choices {
  flex: 0 1 auto;
  min-height: 7rem;
}
.about > *,
.choices > * {
  flex: none;
}
/* The form scrolls its questions itself, so that its buttons always show. */
.choices > form:not(.ask) {
  flex: 0 1 auto;
}
.dock:focus {
  outline: none;
}
header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  color: var(--muted);
  font-size: var(--fs-l);
}
.job {
  color: var(--accent);
  font-weight: 500;
}
.position {
  white-space: nowrap;
}
p {
  margin: 0;
}
.text {
  font-size: 20px;
  line-height: 1.35;
  font-weight: 500;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
code {
  font-family: var(--mono);
}
.note {
  color: var(--fg-2);
  overflow-wrap: anywhere;
  font-size: var(--fs-l);
}
.wrap {
  white-space: pre-wrap;
}
pre {
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--bg);
  font-family: var(--mono);
  font-size: var(--fs-s);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.link {
  align-self: flex-start;
  padding: 2px 10px;
  font-size: var(--fs);
}
.hint button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
}
.hint button:hover {
  color: var(--fg-strong);
}
.thread ol {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ask,
.ask label {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ask select {
  padding: 4px 8px;
}
.buttons {
  display: flex;
  gap: 8px;
}
.buttons button {
  padding: 2px 12px;
}
.free {
  display: flex;
  margin-top: -10px;
  gap: 12px;
  align-items: baseline;
  padding: 5px 12px;
  border-radius: 8px;
}
.free:focus-within {
  background: #33363e;
}
.dock:has(.free:focus-within) :deep(.options button.active) {
  background: none;
}
.free > span {
  width: 12px;
  color: var(--muted);
}
.free :deep(.cm-editor) {
  border: 0;
  background: none;
  outline: none;
}
.free :deep(.cm-content) {
  min-height: 1.5em;
  padding: 0;
}
.free .text-editor {
  flex: 1;
  min-width: 0;
}
.error {
  color: var(--danger);
}
.stale {
  color: var(--accent);
}
.more {
  text-align: right;
}
.more.end {
  visibility: hidden;
}
.hint {
  color: var(--muted);
  font-size: var(--fs);
}
</style>
