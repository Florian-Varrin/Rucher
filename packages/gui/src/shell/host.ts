import type { JobView, PendingItem } from '@rucher/protocol';
import { nextTick } from 'vue';
import {
  agentWorks,
  isCompacting,
  runnerOf,
  targetRuns,
  capabilitiesOf,
} from '../chat/activity.ts';
import { agentDetail } from '../chat/complete.ts';
import {
  composerFocused,
  focusComposer,
  jumpInThread,
  shownThread,
  submitComposer,
} from '../chat/focus.ts';
import { hasFoldLines, selectLine } from '../chat/folds.ts';
import { type Chat, threadKey } from '../chat/store.ts';
import { openMadeProposal, spawnAgent } from '../desk/actions.ts';
import { isMine } from '../desk/jobs.ts';
import type { AgentView } from '../desk/status.ts';
import { hasLeft } from '../desk/early.ts';
import type { Desk } from '../desk/store.ts';
import type { Series } from '../item/store.ts';
import type { Launcher } from '../launch/store.ts';
import { requestedProposals } from '../launch/launch.ts';
import type { Layout } from '../layout/layout.ts';
import type { Modal } from '../modal/store.ts';
import type { References } from '../references/store.ts';
import { createReport } from '../report/store.ts';
import { typedForm, typedOption } from '../report/typed.ts';
import type { TreeSession } from '../tree/tree.ts';
import { vimStore } from '../ui/vim.ts';
import { times } from '../chat/times.ts';
import type { Workspaces } from '../workspaces/store.ts';
import type { Value } from './actions.ts';
import { type CommandHost, step, type SpecsAt } from './commands.ts';
import type { Machine } from './machine.ts';
import type { Notice } from './notice.ts';

export interface HostContext {
  desk: Desk;
  chat: Chat;
  launcher: Launcher;
  references: References;
  series: Series;
  modal: Modal;
  notice: Notice;
  layout: Layout;
  workspaces: Workspaces;
  // The workspace and the session in view.
  workspace: () => string | null;
  session: () => TreeSession | undefined;
  // What Alt+Shift+arrows walk.
  sessions: () => readonly TreeSession[];
  openedItem: () => PendingItem | undefined;
  readable: () => Parameters<Modal['open']>[0] | undefined;
  palette: { isOpen: () => boolean; toggle: () => void };
  settings: { isOpen: () => boolean; toggle: () => void };
  chatView: () => {
    readonly referencesOpen: boolean;
    readonly canPickImages: boolean;
    focusItem(): void;
    openReferences(): void;
    pickImages(): unknown;
    attach(): unknown;
  } | null;
  specs: () => { readonly reading: boolean; open(at?: SpecsAt): unknown } | null;
  tree: () => { focus(): void; focusSearch(): void; openNew(): void } | null;
  jobs: () => { focus(): void } | null;
  machine: Pick<Machine, 'state' | 'toggle'>;
}

const bare = (name: string): string => name.trim().replace(/^@/, '');

const agentValue = (agent: AgentView): Value => ({ value: agent.name, detail: agentDetail(agent) });

// A title with spaces would be read as more than one argument: its number is written instead.
const jobValue = (job: JobView): Value => ({
  value: /\s/.test(job.title) ? String(job.id) : job.title,
  label: job.title,
  detail: job.agents.join(', '),
});

// The job a line names, and what follows: a title with spaces only when nothing does.
function jobIn(jobs: readonly JobView[], args: string): { job: JobView; rest: string } | null {
  const whole = jobs.find((job) => job.title === args);
  if (whole) return { job: whole, rest: '' };
  const [, first = '', rest = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args) ?? [];
  const job =
    jobs.find((each) => String(each.id) === first) ?? jobs.find((each) => each.title === first);
  return job ? { job, rest: rest.trim() } : null;
}

export function createHost(context: HostContext) {
  const { desk, chat, launcher, references, series, modal, notice, layout, workspaces } = context;
  const state = desk.state;
  const served = () => (context.session()?.served === true ? state.selected : null);
  const thread = () => (state.selected ? chat.threads[threadKey(state.selected)] : undefined);
  const connected = () => state.connection === 'open';
  const fail = (error: unknown) => void (state.error = (error as Error).message);

  // Opens a waiting item of the session in view, the first one without an id.
  function open(item?: string): void {
    const session = context.session()?.id;
    if (!session) return;
    series.open(session, item);
    void nextTick(() => context.chatView()?.focusItem());
  }

  // Those waiting, and those of an approved plan or left to their job's owner, which still take
  // actions.
  function actionable(): AgentView[] {
    const view = context.session()?.view;
    const others = view?.agents.filter((agent) => agent.planApproved || agent.expected) ?? [];
    return [...(view?.waiting ?? []), ...others];
  }

  // The agent a typed name means, `@` or not, or why it cannot be acted on.
  function waitingAgent(typed: string): { session: string; agent: AgentView } | string {
    const name = bare(typed);
    const session = context.session();
    const agent = actionable().find((item) => item.name === name);
    return session && agent ? { session: session.id, agent } : `${name} does not wait on you.`;
  }

  // An action typed after an agent's name. One that asks something first opens the item instead.
  async function carry(
    session: string,
    agent: string,
    typed: string,
    item: string | undefined,
  ): Promise<string | null> {
    const report = createReport(desk);
    const options = (await report.load(session, agent))?.options ?? [];
    const option = typedOption(options, typed);
    if (!option) return `${typed} is not offered now.`;
    const asks = option.type === 'promote' || (option.type === 'send-back' && !option.round);
    if (!asks) {
      const result = await report.next(session, agent, option);
      if (result.proposal) {
        await openMadeProposal(desk, launcher, session, result.proposal);
        return null;
      }
      if (!['questions', 'triage', 'promote'].includes(result.open ?? '')) {
        notice.show(result.done);
        return null;
      }
    }
    if (!item) return `${agent} has nothing to answer.`;
    open(item);
    return null;
  }

  const agentsWhere = (test: (session: string, agent: string) => boolean): Value[] => {
    const target = served();
    if (!target) return [];
    return (context.session()?.view?.agents ?? [])
      .filter((agent) => test(target.session, agent.name))
      .map(agentValue);
  };

  const agentsIn = (test: (agent: AgentView) => boolean | undefined): Value[] =>
    served() ? (context.session()?.view?.agents ?? []).filter(test).map(agentValue) : [];

  const withAll = (values: Value[]): Value[] =>
    values.length ? [...values, { value: 'all', detail: 'every one of the session' }] : [];

  // The agents `name` stands for among those offered.
  const named = (values: Value[], name: string): string[] => {
    const offered = values.map((each) => each.value).filter((each) => each !== 'all');
    return name === 'all' ? offered : offered.filter((each) => each === name);
  };

  async function resumeNamed(session: string, agents: readonly string[]): Promise<null> {
    const told = await Promise.all(agents.map((agent) => desk.stops.resume({ session, agent })));
    // One that waits for room is no failure of the command.
    if (told.flat().length) notice.show(told.flat().join(' · '));
    return null;
  }

  const jobsWhere = (test: (session: string, job: JobView) => boolean): JobView[] => {
    const session = context.session();
    if (!session || !connected()) return [];
    return (session.view?.jobs ?? []).filter((job) => test(session.id, job));
  };

  const renamable = () => jobsWhere((_, job) => job.can?.rename === true);
  const agentsOf = (job: number) =>
    (context.session()?.view?.agents ?? []).filter((agent) => agent.job === job);
  // The snapshot's `stop` ages: what `agent.status` says since counts.
  const pausable = () =>
    jobsWhere(
      (session, job) =>
        job.can !== undefined &&
        (agentsOf(job.id).some((agent) => agent.pause) ||
          job.agents.some((agent) => agentWorks(state, session, agent))),
    );
  const paused = () => jobsWhere((_, job) => agentsOf(job.id).some((agent) => agent.resume));

  const doable = () => jobsWhere((_, job) => job.can?.done !== undefined);

  const host: CommandHost = {
    get canLaunch() {
      return served() !== null;
    },
    get canMessage() {
      const can = context.session()?.can;
      return can?.message === true || can?.takeOver === true;
    },
    get canOpenPending() {
      return (
        context.openedItem() !== undefined || (context.session()?.pending.some(isMine) ?? false)
      );
    },
    get canOpenDetail() {
      return context.readable() !== undefined;
    },
    get modalOpen() {
      return (
        modal.state.view !== null ||
        desk.state.jobDone.open !== null ||
        context.chatView()?.referencesOpen === true ||
        context.specs()?.reading === true ||
        context.settings.isOpen() ||
        context.machine.state.open
      );
    },
    get hasThread() {
      return shownThread() !== null;
    },
    jumpInThread,
    get canShowSpecs() {
      return Boolean(workspaces.active.value);
    },
    showSpecs: (at) => void context.specs()?.open(at),
    get canReference() {
      return context.session() !== undefined;
    },
    async references(path) {
      if (!path) {
        context.chatView()?.openReferences();
        return null;
      }
      await references.add([path]);
      const { error } = references.state;
      if (!error) notice.show(`${path.split(/[\\/]/).pop()} attached`);
      return error;
    },
    async documents() {
      const session = context.session();
      if (!session) return [];
      const listed = await desk.request('ref.list', { session: session.id });
      return listed.references
        .filter((item) => item.scope === 'session')
        .map((item) => ({
          value: String(item.id),
          label: item.title ?? item.path,
          detail: item.path,
        }));
    },
    async removeReference(id) {
      const session = context.session();
      if (!session) return null;
      const { reference } = await desk.request('ref.remove', { session: session.id, ref: id });
      notice.show(`${reference.title ?? reference.path} removed`);
      return null;
    },
    get canPickImages() {
      return context.chatView()?.canPickImages === true;
    },
    pickImages: () => void context.chatView()?.pickImages(),
    get canTakeOver() {
      return context.session()?.can.takeOver === true && connected();
    },
    takeOver: () => void context.chatView()?.attach(),
    get canSelectLine() {
      return !context.palette.isOpen() && hasFoldLines();
    },
    get canModify() {
      return served() !== null && (context.session()?.view?.waiting.length ?? 0) > 0;
    },
    get canStream() {
      return served() !== null && thread() !== undefined;
    },
    get running() {
      const target = served();
      return target !== null && targetRuns(state, target.session, null);
    },
    get canCompact() {
      const target = served();
      return (
        target !== null &&
        runnerOf(state, target.session, null)?.compact === true &&
        !isCompacting(state, target.session, null) &&
        chat.threads[threadKey(target)]?.compactAsked !== true
      );
    },
    get compactTakesFocus() {
      const target = served();
      return target !== null && capabilitiesOf(state, target.session, null)?.compactFocus !== false;
    },
    get canResume() {
      return context.session()?.can.resume === true;
    },
    get canArchive() {
      return context.session()?.can.archive === true;
    },
    get canDone() {
      return context.session()?.can.done === true && connected();
    },
    get canHide() {
      return context.session()?.can.hide === true && connected();
    },
    get canPin() {
      return context.session()?.can.pin === true && connected();
    },
    get canUnpin() {
      return context.session()?.can.unpin === true && connected();
    },
    get canCloseSession() {
      return context.session()?.can.close === true;
    },
    get canCreateSession() {
      return Boolean(context.workspace()) && connected();
    },
    get canSearch() {
      return Boolean(workspaces.active.value);
    },
    get canRenameSession() {
      return context.session()?.can.rename === true && connected();
    },
    togglePalette: () => context.palette.toggle(),
    toggleSettings: () => context.settings.toggle(),
    get canShowRoom() {
      return state.snapshot?.room?.gauge !== undefined;
    },
    get roomOpen() {
      // Under Settings, they are not what a key acts on.
      return context.machine.state.open && !context.settings.isOpen();
    },
    toggleRoom: () => context.machine.toggle(),
    cycleWorkspace: (delta) => workspaces.cycle(delta),
    async launch(args) {
      const target = served();
      if (!target) return null;
      const [, word = '', rest = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args) ?? [];
      if (args && launcher.state.kinds.length === 0) await launcher.load(context.workspace());
      const pick = host.launchTypes().some((type) => type.value === word) ? word : '';
      const task = pick ? rest.trim() : args;
      await spawnAgent(desk, launcher, target.session, args ? { pick, task } : {});
      return null;
    },
    launchTypes: () => launcher.state.kinds.map((row) => ({ value: row.name, detail: 'agent' })),
    focusComposer() {
      series.leave();
      void focusComposer();
    },
    get composing() {
      return composerFocused();
    },
    sendMessage: submitComposer,
    focusTree() {
      layout.hidden.left = false;
      void nextTick(() => context.tree()?.focus());
    },
    focusSearch() {
      layout.hidden.left = false;
      void nextTick(() => context.tree()?.focusSearch());
    },
    focusDesk() {
      layout.hidden.right = false;
      void nextTick(() => context.jobs()?.focus());
    },
    toggleSessions: () => layout.toggle('left'),
    toggleJobs: () => layout.toggle('right'),
    closeSession() {
      if (state.selected) desk.closeSession(state.selected.session).catch(fail);
    },
    moveSession(delta) {
      const list = context.sessions().map((item) => item.id);
      const next = step(list, state.selected?.session, delta);
      if (next !== undefined && next !== state.selected?.session) {
        desk.select({ session: next, agent: null });
      }
    },
    openPending() {
      if (!context.session()) return;
      if (context.openedItem() !== undefined) series.skip();
      else open();
    },
    openDetail() {
      const view = context.readable();
      if (view) modal.open(view);
    },
    selectLine,
    async next(args) {
      const [name, action, ...rest] = args.split(/\s+/).filter(Boolean);
      if (!name) {
        host.openPending();
        return null;
      }
      if (rest.length > 0) return 'One action at a time: /agent:next [agent] [action].';
      const found = waitingAgent(name);
      if (typeof found === 'string') return found;
      const { session, agent } = found;
      const current = context.session();
      const item = [...(current?.pending ?? []), ...(current?.view?.aside ?? [])].find(
        (one) => one.agent === agent.name,
      );
      if (!action) {
        if (!item) return `${agent.name} has nothing to answer.`;
        open(item.id);
        return null;
      }
      return carry(session, agent.name, action, item?.id);
    },
    async modify(args) {
      const [, name, text] = /^(\S+)\s+([\s\S]+)$/.exec(args) ?? [];
      if (!name || !text) return 'Say who and what: /agent:modify <agent> <changes>.';
      const found = waitingAgent(name);
      if (typeof found === 'string') return found;
      notice.show(await createReport(desk).modify(found.session, found.agent.name, text));
      return null;
    },
    waitingAgents: () => actionable().map(agentValue),
    async nextOptions(typed) {
      const found = waitingAgent(typed);
      if (typeof found === 'string') return [];
      const report = await createReport(desk).load(found.session, found.agent.name);
      return (report?.options ?? []).map((option) => ({
        value: typedForm(option),
        detail: `${option.label}${option.recommended ? ' (Recommended)' : ''}`,
      }));
    },
    pausableAgents: () => withAll(agentsIn((agent) => agent.pause)),
    async pauseAgent(args) {
      const target = served();
      const name = bare(args);
      if (!target) return null;
      const names = named(host.pausableAgents(), name);
      if (!names.length) return `${name} cannot be paused.`;
      await desk.request('agent.pause', { session: target.session, agents: names });
      return null;
    },
    pausedAgents: () => withAll(agentsIn((agent) => agent.resume)),
    async resumeAgent(args) {
      const target = served();
      const name = bare(args);
      if (!target) return null;
      const names = named(host.pausedAgents(), name);
      return names.length ? resumeNamed(target.session, names) : `${name} is not paused.`;
    },
    compactableAgents: () =>
      agentsWhere(
        (session, agent) =>
          runnerOf(state, session, agent)?.compact === true &&
          !isCompacting(state, session, agent) &&
          chat.threads[threadKey({ session, agent })]?.compactAsked !== true,
      ),
    agentTakesFocus(name) {
      const target = served();
      return target !== null && capabilitiesOf(state, target.session, name)?.compactFocus !== false;
    },
    async compactAgent(args) {
      const target = served();
      const [, typed = '', focus = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args) ?? [];
      const name = bare(typed);
      if (!target) return null;
      if (!host.compactableAgents().some((each) => each.value === name)) {
        return `${name} cannot be compacted now.`;
      }
      if (focus.trim() && !host.agentTakesFocus(name)) return `${name} takes no compact focus.`;
      const agent = { session: target.session, agent: name };
      await chat.compact(agent, focus.trim() || undefined, agentWorks(state, target.session, name));
      return null;
    },
    requestedLaunches: () => {
      const session = context.session();
      return requestedProposals(session?.view ?? null)
        .filter((proposal) => !hasLeft(state.early, `${session!.id}/proposal:${proposal.id}`))
        .map((proposal) => ({ value: String(proposal.id), detail: proposal.label }));
    },
    async dismissLaunch(id) {
      const session = context.session();
      if (!session) return null;
      await desk.dismissProposal(session.id, Number(id));
      return null;
    },
    renamableJobs: () => renamable().map(jobValue),
    async renameJob(args) {
      const session = context.session();
      const found = jobIn(renamable(), args);
      if (!session || !found) return 'No such job can be renamed.';
      if (!found.rest) return 'Say the new name: /job:rename <job> <name>.';
      await desk.request('job.rename', {
        session: session.id,
        job: found.job.id,
        title: found.rest,
      });
      return null;
    },
    doableJobs: () => doable().map(jobValue),
    declareJobDone(args) {
      const session = context.session();
      const found = jobIn(doable(), args);
      if (!session || !found || found.rest) return `Job ${args} cannot be declared done now.`;
      // Where a refusal is listed.
      layout.hidden.right = false;
      desk.jobDone.start({ session: session.id, job: found.job.id });
      return null;
    },
    pausableJobs: () => pausable().map(jobValue),
    async pauseJob(args) {
      const session = context.session();
      const found = jobIn(pausable(), args);
      if (!session || !found || found.rest) return `No job ${args} has an agent to pause.`;
      const { interrupted, goesOn } = await desk.request('job.stop', {
        session: session.id,
        job: found.job.id,
      });
      const said = [
        interrupted.length ? `Paused ${interrupted.join(', ')}.` : 'No agent was at work.',
        goesOn?.length ? `Queued messages keep ${goesOn.join(', ')} going.` : '',
      ];
      notice.show(said.filter(Boolean).join(' '));
      return null;
    },
    pausedJobs: () => paused().map(jobValue),
    async resumeJob(args) {
      const session = context.session();
      const found = jobIn(paused(), args);
      if (!session || !found || found.rest) return `No job ${args} has a paused agent.`;
      const held = agentsOf(found.job.id).filter((agent) => agent.resume);
      const refused = await resumeNamed(
        session.id,
        held.map((agent) => agent.name),
      );
      // The pause held the job's steps too.
      if (refused === null) await desk.resumeJob(session.id, found.job.id);
      return refused;
    },
    toggleStream() {
      const target = state.selected;
      const current = thread();
      if (target && current) chat.setMode(target, current.mode === 'full' ? 'messages' : 'full');
    },
    toggleVim: () => vimStore.toggle(),
    toggleTimes: () => times.toggle(),
    stop() {
      if (state.selected) void chat.interrupt(state.selected);
    },
    compact(focus) {
      if (state.selected) void chat.compact(state.selected, focus, host.running);
    },
    resume() {
      if (state.selected) desk.resumeSession(state.selected.session).catch(fail);
    },
    archive() {
      if (state.selected) desk.archiveSession(state.selected.session).catch(fail);
    },
    done() {
      if (state.selected) desk.doneSession(state.selected.session).catch(fail);
    },
    hide() {
      if (state.selected) desk.hideSession(state.selected.session).catch(fail);
    },
    pin() {
      if (state.selected) desk.pinSession(state.selected.session).catch(fail);
    },
    unpin() {
      if (state.selected) desk.unpinSession(state.selected.session).catch(fail);
    },
    async createSession(name) {
      const workspace = context.workspace();
      if (!name) {
        layout.hidden.left = false;
        void nextTick(() => context.tree()?.openNew());
      } else if (workspace) await desk.createSession(workspace, name);
      return null;
    },
    async createTempSession(name) {
      const workspace = context.workspace();
      if (workspace) await desk.createSession(workspace, name, true);
      return null;
    },
    async renameSession(name) {
      const session = context.session();
      if (session) await desk.renameSession(session.id, name);
      return null;
    },
  };

  return { host, open };
}
