<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import type { DecideResultData, FindingData } from '@rucher/protocol';
import { closesPanel } from '../center/center.ts';
import { kindWords } from '../launch/launch.ts';
import type { Pupitre } from '../pupitre/store.ts';
import {
  type Decision,
  IGNORE,
  IN_MAIN,
  currentFinding,
  inMainMessage,
  isAgentRoute,
  launchParams,
  type PlannedAgent,
  plannedAgents,
  recommendedRoute,
  type RouteChoice,
  routeChoices,
  routeDecision,
  spawnName,
  toDecide,
  toRoute,
} from './triage.ts';

const props = defineProps<{ pupitre: Pupitre; session: string; agent: string }>();
const emit = defineEmits<{ close: []; discuss: []; inMain: [text: string] }>();

interface Launched {
  planned: PlannedAgent;
  state: 'launched' | 'repo' | 'failed';
  // The workspace's repos, when the kind needs a worktree and the workspace has several.
  repos: string[];
  repo: string;
  mission: string | null;
  error: string | null;
}

const root = ref<HTMLElement | null>(null);
const reasonField = ref<HTMLInputElement | null>(null);
const state = reactive({
  findings: [] as FindingData[],
  discussing: [] as number[],
  routes: [] as string[],
  inRun: false,
  loaded: false,
  busy: false,
  error: null as string | null,
  ignoring: false,
  reason: '',
  perFinding: false,
  choices: {} as Record<number, RouteChoice>,
  result: null as DecideResultData | null,
  launched: [] as Launched[],
  askedMain: false,
  picked: null as number | null,
  kindWords: new Set<string>(),
});

const deciding = computed(() => toDecide(state.findings, state.discussing));
const current = computed(() => currentFinding(deciding.value, state.picked));
const routing = computed(() => (deciding.value.length === 0 ? toRoute(state.findings) : []));
const ended = computed(() => state.result !== null && state.result.outcome !== 'pending');
const fixedInMain = computed(() =>
  ended.value ? state.findings.filter((finding) => finding.decision === 'fixed') : [],
);

function isDeciding(finding: FindingData): boolean {
  return deciding.value.some((item) => item.n === finding.n);
}

function recommended(finding: FindingData): string | undefined {
  return recommendedRoute(state.routes, finding, state.inRun);
}

function defaultChoice(finding: FindingData): RouteChoice {
  const route = recommended(finding) ?? IN_MAIN;
  return isAgentRoute(route) ? { route, name: spawnName(finding, state.kindWords) } : { route };
}

function choiceOf(finding: FindingData): RouteChoice {
  return state.choices[finding.n] ?? defaultChoice(finding);
}

function choosePerFinding(): void {
  for (const finding of routing.value) state.choices[finding.n] ??= defaultChoice(finding);
  state.perFinding = true;
}

function routeLabel(choice: RouteChoice): string {
  return isAgentRoute(choice.route) ? `${choice.route} ${choice.name ?? ''}`.trim() : choice.route;
}

// Back on the recommended choice after each step, for the keyboard.
async function focusFirst(): Promise<void> {
  await nextTick();
  root.value
    ?.querySelector<HTMLElement>('button.recommended, [data-testid="triage-close"]')
    ?.focus();
}

async function loadKinds(): Promise<void> {
  const workspace = props.pupitre.state.sessions.find(
    (item) => item.id === props.session,
  )?.workspace;
  try {
    const listed = await props.pupitre.request('kinds.list', workspace ? { workspace } : {});
    state.kindWords = kindWords(listed.kinds);
  } catch {
    state.kindWords = new Set();
  }
}

async function load(): Promise<void> {
  try {
    const result = await props.pupitre.request('findings.list', {
      session: props.session,
      agent: props.agent,
      all: true,
    });
    state.findings = result.findings;
    state.discussing = result.discussing;
    state.routes = result.routes;
    state.inRun = result.inRun;
    state.error = null;
  } catch (error) {
    state.error = (error as Error).message;
  }
  state.loaded = true;
}

async function decide(decisions: Decision[]): Promise<DecideResultData | null> {
  if (state.busy) return null;
  state.busy = true;
  try {
    const result = await props.pupitre.request('findings.decide', {
      session: props.session,
      agent: props.agent,
      decisions,
    });
    state.result = result;
    state.ignoring = false;
    state.reason = '';
    state.picked = null;
    state.error = null;
    await load();
    if (result.outcome !== 'pending') await launchPlanned(result.findings);
    return result;
  } catch (error) {
    state.error = (error as Error).message;
    return null;
  } finally {
    state.busy = false;
    void focusFirst();
  }
}

// Choosing Fix with a new agent is the human's request to launch it, once every finding is routed;
// only a worktree in a workspace of several repos waits for the human to pick one.
async function launchPlanned(findings: readonly FindingData[]): Promise<void> {
  for (const planned of plannedAgents(findings)) {
    const item = reactive<Launched>({
      planned,
      state: 'failed',
      repos: [],
      repo: '',
      mission: null,
      error: null,
    });
    state.launched.push(item);
    try {
      const params = launchParams(props.session, props.agent, planned);
      const suggestion = await props.pupitre.request('launch.suggest', {
        session: props.session,
        kind: params.kind,
        task: params.task,
        attachments: params.attachments,
      });
      item.mission =
        suggestion.mode === 'cold' ? (suggestion.mission ?? params.task ?? null) : null;
      if (suggestion.repos.length > 1) {
        Object.assign(item, { state: 'repo', repos: suggestion.repos, repo: suggestion.repos[0] });
        continue;
      }
      await launch(item);
    } catch (error) {
      item.error = (error as Error).message;
    }
  }
}

async function launch(item: Launched): Promise<void> {
  try {
    await props.pupitre.request('agent.create', {
      ...launchParams(props.session, props.agent, item.planned),
      ...(item.repo ? { repo: item.repo } : {}),
      ...(item.mission ? { mission: item.mission } : {}),
    });
    Object.assign(item, { state: 'launched', error: null });
  } catch (error) {
    Object.assign(item, { state: 'failed', error: (error as Error).message });
  }
}

async function ignore(): Promise<void> {
  if (!state.ignoring) {
    state.ignoring = true;
    await nextTick();
    reasonField.value?.focus();
    return;
  }
  const finding = current.value;
  if (finding && state.reason.trim()) {
    await decide([{ n: finding.n, decision: 'ignored', reason: state.reason.trim() }]);
  }
}

function select(finding: FindingData): void {
  if (finding.n === current.value?.n || !isDeciding(finding)) return;
  state.picked = finding.n;
  state.ignoring = false;
  state.reason = '';
  void focusFirst();
}

function shortcut(event: KeyboardEvent): void {
  if (closesPanel(event)) {
    emit('close');
    return;
  }
  if (state.ignoring || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement | null;
  if (target?.tagName === 'TEXTAREA' || target?.tagName === 'INPUT') return;
  if (!current.value) return;
  if (event.key === '1') {
    event.preventDefault();
    void decide([{ n: current.value.n, decision: 'fix' }]);
  } else if (event.key === '2') {
    event.preventDefault();
    ignore();
  } else if (event.key === '3') {
    event.preventDefault();
    void decide([{ n: current.value.n, decision: 'deferred' }]);
  } else if (event.key === '4') {
    event.preventDefault();
    void discuss();
  }
}

async function discuss(): Promise<void> {
  const finding = current.value;
  if (finding && (await decide([{ n: finding.n, decision: 'discuss' }]))) emit('discuss');
}

// A refused route (a name Carnet will not take) opens the per-finding choice, where names edit.
async function acceptAll(): Promise<DecideResultData | null> {
  const result = await decide(
    routing.value.map((finding) => routeDecision(finding.n, defaultChoice(finding))),
  );
  if (!result && state.error) choosePerFinding();
  return result;
}

function recordRoutes(): Promise<DecideResultData | null> {
  return decide(routing.value.map((finding) => routeDecision(finding.n, choiceOf(finding))));
}

const routesValid = computed(() =>
  routing.value.every((finding) => {
    const choice = choiceOf(finding);
    if (choice.route === IGNORE) return Boolean(choice.reason?.trim());
    return !isAgentRoute(choice.route) || Boolean(choice.name?.trim());
  }),
);

function setRoute(finding: FindingData, route: string): void {
  const choice = (state.choices[finding.n] ??= defaultChoice(finding));
  choice.route = route;
  if (isAgentRoute(route)) choice.name ||= spawnName(finding, state.kindWords);
}

function askMain(): void {
  state.askedMain = true;
  emit('inMain', inMainMessage(props.agent, fixedInMain.value));
}

function outcomeText(result: DecideResultData): string {
  if (result.outcome === 'looping' && result.round) {
    return `Round ${result.round.used} of ${result.round.rounds} sent back: ${props.agent} stays open until its target finishes.`;
  }
  if (result.outcome === 'promoting') {
    return `${props.agent} keeps its findings to fix: promote it to implement.`;
  }
  if (result.outcome === 'deferred') {
    return `${result.deferred} deferred: ${props.agent} stays open.`;
  }
  if (result.outcome === 'corrected') return `Corrected: ${props.agent} was already closed.`;
  return `${props.agent} triaged: ${result.note ?? 'done'}, closed.`;
}

onMounted(() => {
  void Promise.all([loadKinds(), load()]).then(focusFirst);
});
</script>

<template>
  <section
    ref="root"
    class="card"
    data-testid="triage-card"
    :aria-label="`Findings of ${agent}`"
    @keydown="shortcut"
  >
    <p v-if="state.error" class="error" role="alert" data-testid="triage-error">
      {{ state.error }}
    </p>

    <section v-if="ended && state.result" data-testid="triage-done" aria-label="Round ended">
      <p class="outcome">{{ outcomeText(state.result) }}</p>
      <p v-if="state.result.sent.length > 0" data-testid="triage-sent">
        Sent back: {{ state.result.sent.join(', ') }}; the server hands them to its target.
      </p>
      <ul v-if="state.launched.length > 0" class="launched" data-testid="triage-launched">
        <li v-for="item in state.launched" :key="item.planned.name">
          <span v-if="item.state === 'launched'">
            {{ item.planned.kind }} {{ item.planned.name }} launched
          </span>
          <form
            v-else-if="item.state === 'repo'"
            class="repo"
            :data-testid="`triage-repo-${item.planned.name}`"
            @submit.prevent="launch(item)"
          >
            {{ item.planned.kind }} {{ item.planned.name }} in
            <select v-model="item.repo" :aria-label="`Repo of ${item.planned.name}`">
              <option v-for="repo in item.repos" :key="repo" :value="repo">{{ repo }}</option>
            </select>
            <button type="submit" class="recommended">Launch</button>
          </form>
          <span v-else class="error">
            {{ item.planned.kind }} {{ item.planned.name }} not launched: {{ item.error }}
          </span>
        </li>
      </ul>
      <p v-if="fixedInMain.length > 0" data-testid="triage-in-main">
        In main: {{ fixedInMain.map((finding) => finding.n).join(', ') }}.
        <button
          type="button"
          data-testid="triage-ask-main"
          :disabled="state.askedMain"
          @click="askMain"
        >
          {{ state.askedMain ? 'Sent to the main' : 'Ask the main to fix them' }}
        </button>
      </p>
      <button type="button" data-testid="triage-close" @click="emit('close')">Close</button>
    </section>

    <template v-else-if="current">
      <p class="pass">Pass 1, what</p>
      <ol class="blocks" aria-label="Findings">
        <li
          v-for="finding in state.findings"
          :key="finding.n"
          :class="['block', { current: finding.n === current.n, decided: !isDeciding(finding) }]"
        >
          <article
            :data-testid="finding.n === current.n ? 'triage-finding' : undefined"
            :data-n="finding.n"
            :tabindex="finding.n !== current.n && isDeciding(finding) ? 0 : undefined"
            @click="select(finding)"
            @keydown.enter.self="select(finding)"
          >
            <p class="header">
              <span :class="['severity', finding.severity]">{{
                finding.severity.replace('_', ' ')
              }}</span>
              R {{ finding.n }}/{{ finding.total }}
              <span v-if="finding.n === current.n && current.decision === 'deferred'">
                · deferred earlier</span
              >
              <span v-if="state.discussing.includes(finding.n)" class="badge">
                · 💬 discussing</span
              >
              <span v-if="!isDeciding(finding) && finding.decision" class="badge">
                · {{ finding.decision }}</span
              >
            </p>
            <p v-if="finding.location" class="location">{{ finding.location }}</p>
            <p class="text">{{ finding.text }}</p>
            <p v-if="finding.fix" class="fix">Proposed fix: {{ finding.fix }}</p>
          </article>
          <template v-if="finding.n === current.n">
            <div class="actions" role="group" aria-label="Decision">
              <button
                type="button"
                class="recommended"
                data-testid="triage-fix"
                :disabled="state.busy"
                @click="decide([{ n: current.n, decision: 'fix' }])"
              >
                Fix (Recommended)
                <span class="muted">· route: {{ recommended(current) ?? 'none' }}</span>
              </button>
              <button
                type="button"
                data-testid="triage-ignore"
                :disabled="state.busy"
                @click="ignore"
              >
                Ignore
              </button>
              <button
                type="button"
                data-testid="triage-later"
                :disabled="state.busy"
                @click="decide([{ n: current.n, decision: 'deferred' }])"
              >
                Later
              </button>
              <button
                type="button"
                data-testid="triage-discuss"
                :disabled="state.busy"
                @click="discuss"
              >
                Discuss with the main
              </button>
            </div>
            <form v-if="state.ignoring" class="reason" @submit.prevent="ignore">
              <input
                ref="reasonField"
                v-model="state.reason"
                aria-label="Why ignore it"
                placeholder="Short reason · Enter records it"
                data-testid="triage-reason"
              />
              <button type="submit" :disabled="state.busy || !state.reason.trim()">
                Ignore it
              </button>
            </form>
          </template>
        </li>
      </ol>
      <p class="muted left" data-testid="triage-summary">
        {{ state.findings.length - deciding.length }}/{{ state.findings.length }} decided ·
        {{ deciding.length }} to decide, then the routes.
      </p>
    </template>

    <template v-else-if="routing.length > 0">
      <p class="pass">Pass 2, how</p>
      <ul class="routes" data-testid="triage-routes">
        <li v-for="finding in routing" :key="finding.n" :data-testid="`triage-route-${finding.n}`">
          <p class="line">
            <span class="header">R {{ finding.n }}/{{ finding.total }}</span>
            {{ finding.text }}
          </p>
          <p v-if="!state.perFinding" class="muted">→ {{ routeLabel(defaultChoice(finding)) }}</p>
          <div v-else class="choose">
            <label>
              <span class="sr-only">Route of finding {{ finding.n }}</span>
              <select
                :value="choiceOf(finding).route"
                :data-testid="`triage-route-select-${finding.n}`"
                @change="setRoute(finding, ($event.target as HTMLSelectElement).value)"
              >
                <option
                  v-for="route in routeChoices(state.routes, recommended(finding))"
                  :key="route"
                  :value="route"
                >
                  {{ route }}{{ route === recommended(finding) ? ' (Recommended)' : '' }}
                </option>
                <option :value="IGNORE">ignore</option>
              </select>
            </label>
            <input
              v-if="isAgentRoute(choiceOf(finding).route)"
              v-model="choiceOf(finding).name"
              :aria-label="`Agent name for finding ${finding.n}`"
              :data-testid="`triage-route-name-${finding.n}`"
              placeholder="agent name"
            />
            <input
              v-else-if="choiceOf(finding).route === IGNORE"
              v-model="choiceOf(finding).reason"
              :aria-label="`Why ignore finding ${finding.n}`"
              :data-testid="`triage-route-reason-${finding.n}`"
              placeholder="short reason"
            />
          </div>
        </li>
      </ul>
      <p v-if="state.perFinding" class="muted left">
        The same agent name on several findings gives them to one agent.
      </p>
      <div class="actions">
        <template v-if="!state.perFinding">
          <button
            type="button"
            class="recommended"
            data-testid="triage-accept-all"
            :disabled="state.busy"
            @click="acceptAll"
          >
            Accept all recommended (Recommended)
          </button>
          <button
            type="button"
            data-testid="triage-per-finding"
            :disabled="state.busy"
            @click="choosePerFinding"
          >
            Choose per finding
          </button>
        </template>
        <button
          v-else
          type="button"
          class="recommended"
          data-testid="triage-record-routes"
          :disabled="state.busy || !routesValid"
          @click="recordRoutes"
        >
          Record the routes
        </button>
      </div>
    </template>

    <div v-else-if="state.loaded" class="done" data-testid="triage-empty">
      <p>Nothing left to decide or route.</p>
      <button type="button" @click="emit('close')">Close</button>
    </div>
  </section>
</template>

<style scoped>
.card {
  padding: 16px 20px;
  font-size: var(--fs);
}
.pass {
  margin: 0 0 8px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted-2);
}
.blocks {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.block {
  padding: 8px 12px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.block.current {
  border-color: var(--accent);
}
.block:not(.current):not(.decided) {
  cursor: pointer;
}
.block.decided {
  opacity: 0.55;
}
.block p,
.routes p {
  margin: 2px 0;
}
.header {
  font-family: var(--mono);
  font-size: var(--fs-s);
  color: var(--muted);
}
.severity {
  padding: 0 5px;
  border: 1px solid var(--border-strong);
  border-radius: 3px;
  text-transform: uppercase;
  font-size: var(--fs-xs);
}
.severity.blocking {
  color: var(--danger);
  border-color: var(--danger);
}
.severity.to_fix {
  color: var(--accent);
  border-color: var(--accent);
}
.location {
  font-family: var(--mono);
  color: var(--fg-2);
}
.text {
  font-size: var(--fs-l);
}
.fix,
.muted {
  color: var(--muted);
}
.left {
  margin: 10px 0 0;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
button {
  padding: 3px 10px;
  background: var(--panel-2);
}
button.recommended {
  border-color: var(--accent);
}
.reason {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
input,
select {
  padding: 3px 6px;
}
.reason input {
  flex: 1;
}
.routes {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.routes li {
  padding: 8px 12px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.choose {
  display: flex;
  gap: 6px;
  margin-top: 4px;
}
.repo {
  display: inline-flex;
  gap: 6px;
  align-items: baseline;
}
.launched {
  margin: 6px 0;
  padding-left: 18px;
}
.error {
  color: var(--danger);
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
.outcome {
  font-weight: 600;
}
</style>
