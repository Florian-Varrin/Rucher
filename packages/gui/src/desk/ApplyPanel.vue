<script setup lang="ts">
import type { ApplyChoice, ApplyEntry, ApplyRepo } from '@rucher/protocol';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onBeforeUpdate,
  onUpdated,
  ref,
  shallowRef,
  watch,
} from 'vue';
import {
  type ApplyRow,
  applySubject,
  gestureKey,
  hasApplies,
  repoLabel,
  repoName,
  stackRows,
} from './applies.ts';
import { CHECKING, worksWords } from './early.ts';
import type { Hold } from './hold.ts';
import type { Desk } from './store.ts';

const props = defineProps<{ desk: Desk; session: string; hold: Hold }>();
// The block left the page while it held the focus.
const emit = defineEmits<{ lost: [] }>();

const CHOICES: Record<ApplyChoice, string> = {
  'send-back': 'Send back',
  'apply-anyway': 'Apply anyway',
  retry: 'Retry',
  cancel: 'Cancel apply',
};
const CAUSES = { conflict: 'Conflict', check: 'Check failed', target: 'Refused by the repo' };
const FLAGS = { conflicts: 'conflict markers', 'check-failed': 'check failed' };
const GESTURES = { apply: 'Applying…', unapply: 'Unapplying…', commit: 'Committing…' };

const live = computed(() => {
  const read = props.desk.state.applies;
  return read.session === props.session ? read.repos.filter(hasApplies) : [];
});
// What was shown when the pointer clicked: it stays until the pointer moves.
const frozen = shallowRef<ApplyRepo[] | null>(null);
const repos = computed(() => frozen.value ?? live.value);
const committable = computed(() =>
  live.value.some(({ stack }) =>
    stack.some((entry) => entry.session === props.session && entry.commitsAll),
  ),
);
const asking = ref<string | null>(null);
const root = ref<HTMLElement | null>(null);

watch(
  () => props.hold.held.value,
  (held) => {
    if (held) return;
    frozen.value = null;
    if (asking.value && !has('stack', Number(asking.value.split(' ').at(-1)))) asking.value = null;
  },
);
onBeforeUnmount(() => props.hold.release());

function has(list: 'queue' | 'stack', id: number): boolean {
  return live.value.some((repo) => repo[list].some((entry) => entry.id === id));
}

const lockOf = ({ repo }: ApplyRepo) => live.value.find((one) => one.repo === repo)?.lock;

type Kind = Parameters<typeof gestureKey>[0];

// What the gesture says while on its way, or while the server is still at it.
function words(kind: Kind, entry?: ApplyEntry): string | null {
  const subject = applySubject(props.session, gestureKey(kind, entry));
  const held = props.desk.state.applies.held[subject] ? CHECKING : null;
  return worksWords(props.desk.state.early[subject]) ?? held;
}
const running = (kind: Kind, entry?: ApplyEntry) => words(kind, entry) !== null;

function doing(entry: ApplyEntry): string {
  const kinds: Kind[] = ['commit', 'unapply', 'resolve'];
  return kinds.map((kind) => words(kind, entry)).find(Boolean) ?? '';
}

// Not once the block it answers has given way to another.
function offered({ id, blocked }: ApplyEntry, choice: ApplyChoice): boolean {
  const shown = JSON.stringify(blocked);
  return live.value.some(({ queue }) =>
    queue.some(
      (entry) =>
        entry.id === id &&
        entry.choices?.includes(choice) &&
        JSON.stringify(entry.blocked) === shown,
    ),
  );
}

// Who has a blocked or sent back apply, when no choice is offered or they are not going on.
function onIt({ session, agent, state, choices }: ApplyEntry): string | null {
  if (state !== 'blocked' && state !== 'sent-back') return null;
  const open = props.desk.state.snapshot?.workspaces
    .flatMap((item) => item.sessions)
    .find((item) => item.id === session)
    ?.agents.filter((item) => item.status !== 'closed');
  // Another may resolve it in its place.
  const resolver = open?.find((item) => item.name === `apply-${agent}`);
  const found = resolver ?? open?.find((item) => item.name === agent);
  const name = resolver?.name ?? agent;
  if (found?.status === 'answer') return `${name} waits for an answer`;
  if (found?.status === 'blocked') return `${name} is blocked`;
  if (found?.stopped) return `${name} is ${found.state}`;
  return choices ? null : `${name} works on it`;
}

function accept(event: MouseEvent): boolean {
  const shown = repos.value;
  if (!props.hold.accept(event)) return false;
  frozen.value = props.hold.held.value ? shown : null;
  return true;
}

function commit(event: MouseEvent, entry?: ApplyEntry): void {
  if (!accept(event) || (entry && !has('stack', entry.id))) return;
  void props.desk.applies.commit(props.session, entry, entry?.byHand);
}

function unapply(event: MouseEvent, { entry, entries }: ApplyRow): void {
  if (!accept(event) || !has('stack', entry.id)) return;
  // The pointer keeps the question in place until it moves.
  if (!props.hold.held.value) asking.value = null;
  const namesake = live.value.some(({ stack }) =>
    stack.some(
      (other) =>
        other.session === entry.session &&
        other.agent === entry.agent &&
        other.owner !== entry.owner,
    ),
  );
  // By id, one that a later apply passed meanwhile is refused rather than widened.
  const byId = namesake || entries.length === 1;
  const ids = byId ? entries.map((one) => one.id).toReversed() : undefined;
  void props.desk.applies.unapply(props.session, entry, ids);
}

function resolve(event: MouseEvent, entry: ApplyEntry, choice: ApplyChoice): void {
  if (!accept(event) || !offered(entry, choice)) return;
  void props.desk.applies.resolve(props.session, entry, choice);
}

async function ask(key: string | null, event: MouseEvent): Promise<void> {
  if (!accept(event)) return;
  const holder = (event.currentTarget as HTMLElement).closest('li')!;
  asking.value = key;
  await nextTick();
  holder.querySelector<HTMLElement>(key ? '[data-cancel]' : '[data-unapply]')?.focus();
}

const nameOf = (repo: string) => repoLabel(repos.value, repo);

// An entry with several repos is listed in each; its choices stand in one.
function offersIn(entry: ApplyEntry, { repo }: ApplyRepo): boolean {
  return (entry.blocked?.[0]?.repo ?? entry.repos[0]?.repo) === repo;
}

function stateOf(entry: ApplyEntry): string {
  if (entry.state === 'queued') {
    return entry.waitsFor ? `waits for ${entry.waitsFor}` : 'queued';
  }
  return entry.state === 'sent-back' ? 'sent back' : entry.state;
}

function who(entry: ApplyEntry): string {
  if (entry.session === props.session) return entry.agent;
  const session = props.desk.state.sessions.find((item) => item.id === entry.session);
  return `${entry.agent} (${session?.name ?? entry.session})`;
}

// Never on another button: a second Enter would act on something else.
let held: string | null = null;
onBeforeUpdate(() => {
  const active = document.activeElement as HTMLElement;
  held = root.value?.contains(active)
    ? (active.closest<HTMLElement>('[data-entry]')?.dataset.entry ?? '')
    : null;
});
onUpdated(() => {
  const active = document.activeElement;
  // A button just disabled may still hold the focus, which the browser then gives to the page.
  if (held === null || (active && active !== document.body && !active.matches(':disabled'))) return;
  const target =
    root.value?.querySelector<HTMLElement>(`[data-entry="${held}"]`) ??
    root.value?.querySelector('section');
  if (target) target.focus({ preventScroll: true });
  else emit('lost');
});
</script>

<template>
  <div ref="root" class="applies">
    <section
      v-if="repos.length > 0"
      aria-labelledby="applies-title"
      data-testid="applies"
      tabindex="-1"
    >
      <div class="head">
        <h2 id="applies-title">Applies</h2>
        <span class="muted doing" role="status" data-testid="commit-all-doing">{{
          committable ? words('commit') : ''
        }}</span>
        <button
          type="button"
          data-testid="commit-all"
          :class="{ hidden: !committable }"
          :disabled="!committable"
          :aria-disabled="running('commit')"
          @click="commit($event)"
        >
          Commit all
        </button>
      </div>
      <div
        v-for="repo in repos"
        :key="repo.repo"
        class="repo"
        role="group"
        :aria-label="`Applies in ${nameOf(repo.repo)}`"
        :data-testid="`applies-${repoName(repo.repo)}`"
      >
        <div class="head">
          <h3 :title="repo.repo">{{ nameOf(repo.repo) }}</h3>
          <span class="muted" role="status" data-testid="apply-lock">{{
            lockOf(repo) ? GESTURES[lockOf(repo)!.operation] : ''
          }}</span>
        </div>
        <template v-if="repo.queue.length > 0">
          <h4>Queue</h4>
          <ul>
            <li
              v-for="entry in repo.queue"
              :key="entry.id"
              :class="{ gone: !has('queue', entry.id) }"
              :data-testid="`queued-${entry.id}`"
              :data-entry="entry.id"
              tabindex="-1"
            >
              <p>
                <span class="name">{{ who(entry) }}</span>
                <span class="state" :class="{ blocked: entry.state === 'blocked' }">{{
                  stateOf(entry)
                }}</span>
              </p>
              <template v-for="block in entry.blocked" :key="`${block.repo} ${block.cause}`">
                <p class="blocked">{{ CAUSES[block.cause] }} in {{ nameOf(block.repo) }}</p>
                <ul v-if="block.files.length > 0" class="files" aria-label="Files">
                  <li v-for="file in block.files" :key="file">{{ file }}</li>
                </ul>
                <pre
                  v-if="block.lines.length > 0"
                  tabindex="0"
                  role="group"
                  :aria-label="`${CAUSES[block.cause]} lines of ${entry.agent}`"
                  @keydown.stop
                  >{{ block.lines.join('\n') }}</pre>
              </template>
              <p v-if="offersIn(entry, repo) && onIt(entry)" class="state" role="status">
                {{ onIt(entry) }}
              </p>
              <p v-if="offersIn(entry, repo) && (entry.choices || doing(entry))" class="actions">
                <button
                  v-for="choice in entry.choices"
                  :key="choice"
                  type="button"
                  :data-testid="`${choice}-${entry.id}`"
                  :aria-label="`${CHOICES[choice]}: ${entry.agent}`"
                  :aria-disabled="!offered(entry, choice) || running('resolve', entry)"
                  @click="resolve($event, entry, choice)"
                >
                  {{ CHOICES[choice] }}
                </button>
                <span class="state" role="status">{{ doing(entry) }}</span>
              </p>
            </li>
          </ul>
        </template>
        <template v-if="repo.stack.length > 0">
          <h4>Applied, not committed</h4>
          <ol>
            <li
              v-for="{ entry, entries, files, unwritten } in stackRows(repo.stack, nameOf)"
              :key="entry.id"
              :class="{ gone: !has('stack', entry.id) }"
              :data-testid="`stacked-${entry.id}`"
              :data-entry="entry.id"
              tabindex="-1"
            >
              <p :title="files.join('\n')">
                <span class="name">{{ who(entry) }}</span>
                <span v-for="flag in entry.flags" :key="flag" class="flag">{{ FLAGS[flag] }}</span>
                <span v-if="entry.session === session && entry.commitsAll === false" class="state"
                  >not in Commit all</span
                >
              </p>
              <p v-if="unwritten.length > 0" class="blocked">
                Left out: {{ unwritten.join(', ') }}
              </p>
              <p v-if="entry.onItsOwn" class="state" data-testid="on-its-own">
                Commits by itself {{ entry.onItsOwn }}
              </p>
              <p v-if="entry.note" class="state" role="status">{{ entry.note }}</p>
              <template v-if="asking === `${repo.repo} ${entry.id}`">
                <p :data-testid="`unapply-question-${entry.id}`">
                  Take back what {{ entry.agent }} changed in these files?
                </p>
                <ul class="files" aria-label="Files">
                  <li v-for="file in files" :key="file">{{ file }}</li>
                </ul>
                <p class="actions">
                  <button
                    type="button"
                    :data-testid="`unapply-confirm-${entry.id}`"
                    :aria-label="`Unapply ${entry.agent}: ${files.join(', ')}`"
                    :aria-disabled="!has('stack', entry.id) || running('unapply', entry)"
                    @click="unapply($event, { entry, entries, files, unwritten })"
                  >
                    Unapply
                  </button>
                  <button type="button" data-cancel @click="ask(null, $event)">Cancel</button>
                  <span class="state" role="status">{{ doing(entry) }}</span>
                </p>
              </template>
              <p v-else class="actions">
                <button
                  type="button"
                  :data-testid="`commit-${entry.id}`"
                  :aria-label="`${entry.byHand ? 'Committed by hand' : 'Commit'}: ${entry.agent}`"
                  :aria-disabled="!has('stack', entry.id) || running('commit', entry)"
                  @click="commit($event, entry)"
                >
                  {{ entry.byHand ? 'Committed by hand' : 'Commit' }}
                </button>
                <button
                  type="button"
                  data-unapply
                  :data-testid="`unapply-${entry.id}`"
                  :aria-label="`Unapply ${entry.agent}`"
                  :aria-disabled="!has('stack', entry.id) || running('unapply', entry)"
                  @click="ask(`${repo.repo} ${entry.id}`, $event)"
                >
                  Unapply…
                </button>
                <span class="state" role="status">{{ doing(entry) }}</span>
              </p>
            </li>
          </ol>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
section {
  padding-top: 20px;
}
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
section > .head {
  padding: 0 10px 4px;
}
h2 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--fg-2);
}
h3,
h4 {
  margin: 0;
}
h4 {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
h3 {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: var(--fs-xl);
  font-weight: 500;
}
h4 {
  padding-top: 4px;
  font-size: var(--fs);
  font-weight: 400;
  color: var(--muted);
}
.repo {
  padding: 4px 10px 8px;
}
p {
  margin: 0;
  overflow-wrap: anywhere;
}
ul,
ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  padding: 3px 0;
}
.name {
  font-weight: 500;
}
.state,
.flag {
  margin-left: 8px;
  font-size: var(--fs);
  color: var(--muted);
}
.blocked,
.flag {
  color: var(--warning);
}
p.state {
  margin-left: 0;
}
.muted {
  color: var(--muted);
}
.doing {
  margin-left: auto;
  font-size: var(--fs);
}
.files {
  font-family: var(--mono);
  font-size: var(--fs);
  overflow-wrap: anywhere;
}
.files li {
  padding: 0;
}
pre {
  max-height: 160px;
  overflow: auto;
  margin: 4px 0;
  padding: 6px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-family: var(--mono);
  font-size: var(--fs);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 2px;
}
.hidden {
  visibility: hidden;
}
.gone {
  opacity: 0.45;
}
button {
  padding: 2px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
  font-size: var(--fs);
}
button:hover {
  background: var(--hover);
}
button:focus-visible,
pre:focus-visible,
li:focus-visible,
section:focus-visible {
  outline: 2px solid var(--focus);
}
button[aria-disabled='true'] {
  color: var(--muted);
  cursor: default;
}
</style>
