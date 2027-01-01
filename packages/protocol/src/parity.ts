import type { FinalMethodName } from './methods.ts';

// What a client does, a main does with a tool (parity): each final method names the action it calls
// (a path on the Carnet facade, or `runners.<method>` on the server) and the MCP tool a server
// main gets for it. A method with no tool says why.
export interface ParityEntry {
  action: string | null;
  tool: string | null;
  reason?: string;
}

const CLIENT = 'Client plumbing: a main has no use for it';
const HUMAN = "The human's gesture on a session, never a main's";
const KINDS = 'For the launch proposal; a main names a kind and agent_create resolves it';
const EDITORS =
  "The editors' gesture; a main edits a definition file like any other, rucher kinds check checks it";

export const PARITY: Record<FinalMethodName, ParityEntry> = {
  initialize: { action: null, tool: null, reason: CLIENT },
  'server.status': { action: null, tool: null, reason: CLIENT },
  'server.stop': { action: null, tool: null, reason: CLIENT },
  'machine.use': { action: null, tool: null, reason: CLIENT },
  'state.snapshot': {
    action: 'status.view',
    tool: null,
    reason: 'A client rebuilds its state from it; a main reads agent_list and session_resume_info',
  },
  'state.subscribe': { action: null, tool: null, reason: CLIENT },
  'workspace.list': { action: null, tool: null, reason: 'A main lives in one workspace' },
  'session.list': { action: 'sessions.list', tool: 'session_list' },
  'session.choices': { action: 'runners.choices', tool: null, reason: HUMAN },
  'session.create': { action: 'runners.create', tool: null, reason: HUMAN },
  'session.resume': { action: 'runners.resume', tool: null, reason: HUMAN },
  'session.close': { action: 'runners.close', tool: null, reason: HUMAN },
  'session.detach': { action: 'runners.detach', tool: null, reason: HUMAN },
  'session.archive': { action: 'runners.archive', tool: 'session_archive' },
  'session.rename': { action: 'runners.rename', tool: 'session_new' },
  'session.done': { action: 'runners.done', tool: null, reason: HUMAN },
  'session.hide': { action: 'runners.hide', tool: null, reason: HUMAN },
  'session.pin': { action: 'runners.pin', tool: null, reason: HUMAN },
  'session.unpin': { action: 'runners.unpin', tool: null, reason: HUMAN },
  'job.rename': { action: 'jobs.rename', tool: 'job_rename' },
  'job.show': { action: 'plans.showJob', tool: null, reason: CLIENT },
  'job.stop': { action: 'runners.stopJob', tool: 'agent_interrupt' },
  'job.done': { action: 'jobs.end', tool: 'job_done' },
  'job.step': { action: 'steps.skip', tool: 'unblock' },
  'job.resume': { action: 'steps.hold', tool: 'unblock' },
  'permission.cancel': { action: 'permissions.cancel', tool: null, reason: HUMAN },
  'command.start': {
    action: 'runners.startCommand',
    tool: null,
    reason: 'No model starts anything without room',
  },
  find: { action: 'search.find', tool: 'session_find' },
  'launch.suggest': {
    action: 'suggestLaunch',
    tool: null,
    reason: "The launch proposal's defaults; a main's agent_create resolves them as it launches",
  },
  'launch.request': {
    action: 'runners.request',
    tool: null,
    reason: "The human's instruction to the main, which prepares the proposal",
  },
  'launch.prepare': { action: 'launchProposals.prepare', tool: 'launch_prepare' },
  'launch.dismiss': { action: 'launchProposals.dismiss', tool: 'launch_dismiss' },
  'agent.create': { action: 'agents.create', tool: 'agent_create' },
  'agent.list': { action: 'status.session', tool: 'agent_list' },
  'agent.context': {
    action: 'loaded',
    tool: null,
    reason: "A client's context panel; a main reads agent_brief",
  },
  'agent.report': { action: 'agents.summary', tool: 'agent_report' },
  'agent.promote': { action: 'agents.promoteWith', tool: 'agent_promote' },
  'agent.inject': { action: 'agents.inject', tool: 'agent_inject' },
  'agent.modify': { action: 'agents.modify', tool: 'agent_modify' },
  'agent.close': { action: 'agents.drop', tool: 'agent_drop' },
  'agent.pause': { action: 'runners.interrupt', tool: 'agent_interrupt' },
  'agent.resume': { action: 'agents.atWork', tool: 'agent_resume' },
  'agent.later': { action: 'agents.later', tool: 'agent_step' },
  'agent.next': {
    action: 'agents.next',
    tool: null,
    reason:
      "The supervisor's pick among a waiting agent's options; a main takes the same steps with its own tools, as agent_report's next: text says",
  },
  'queue.reorder': { action: 'agents.reorderQueue', tool: 'queue_reorder' },
  'chat.send': {
    action: 'runners.send',
    tool: null,
    reason: "The human's message to the main; a main writes to an agent with agent_modify",
  },
  'chat.edit': { action: null, tool: null, reason: HUMAN },
  'chat.force': { action: null, tool: null, reason: HUMAN },
  'chat.moment': { action: null, tool: null, reason: HUMAN },
  'chat.withdraw': { action: 'runners.withdraw', tool: null, reason: HUMAN },
  'chat.interrupt': { action: 'runners.interrupt', tool: 'agent_interrupt' },
  'chat.compact': { action: 'runners.compact', tool: 'agent_compact' },
  'chat.commands': { action: 'runners.commands', tool: null, reason: CLIENT },
  'chat.history': { action: null, tool: null, reason: CLIENT },
  'questions.list': { action: 'questions.list', tool: 'agent_questions' },
  'questions.answer': { action: 'agents.answer', tool: 'agent_answer' },
  'findings.list': { action: 'findings.list', tool: 'review_findings' },
  'findings.decide': { action: 'findings.decideAndClose', tool: 'review_decide' },
  'discussion.open': {
    action: 'discussions.openThread',
    tool: null,
    reason: 'A main opens a discussion with discuss in review_decide or agent_answer',
  },
  'discussion.list': {
    action: 'discussions.listThreads',
    tool: null,
    reason: 'A main reads the discussions in review_findings and agent_questions',
  },
  'discussion.settle': {
    action: 'discussions.settlement',
    tool: null,
    reason: 'A main settles a discussed item with agent_answer or review_decide',
  },
  'permission.resolve': {
    action: 'runners.resolvePermission',
    tool: null,
    reason: "A permission is the human's gesture, or a rule's",
  },
  'pending.list': { action: null, tool: 'agent_list' },
  'pending.reply': {
    action: null,
    tool: null,
    reason: "The supervisor's own reply; a main uses the tool of each gesture",
  },
  'plan.show': { action: 'plans.show', tool: 'agent_report' },
  'plan.save': { action: 'plans.edit', tool: 'plan_save' },
  'plan.stepChoices': {
    action: 'plans.stepChoices',
    tool: null,
    reason: "A main edits the plan's text with plan_save",
  },
  'plan.setStep': {
    action: 'plans.setStep',
    tool: null,
    reason: "A main edits the plan's text with plan_save",
  },
  'kinds.list': { action: 'kinds', tool: null, reason: KINDS },
  'kinds.show': { action: 'kinds', tool: null, reason: KINDS },
  'kinds.check': { action: null, tool: null, reason: EDITORS },
  'kinds.save': { action: null, tool: null, reason: EDITORS },
  'kinds.customize': { action: null, tool: null, reason: EDITORS },
  'kinds.delete': { action: null, tool: null, reason: EDITORS },
  'kinds.rename': { action: null, tool: null, reason: EDITORS },
  'kinds.original': { action: null, tool: null, reason: EDITORS },
  'kinds.undo': { action: null, tool: null, reason: EDITORS },
  'presets.list': {
    action: null,
    tool: null,
    reason: 'For a client that offers them; a main names a preset and agent_create resolves it',
  },
  'presets.show': { action: null, tool: null, reason: EDITORS },
  'presets.check': { action: null, tool: null, reason: EDITORS },
  'presets.save': { action: null, tool: null, reason: EDITORS },
  'presets.customize': { action: null, tool: null, reason: EDITORS },
  'presets.delete': { action: null, tool: null, reason: EDITORS },
  'presets.rename': { action: null, tool: null, reason: EDITORS },
  'presets.original': { action: null, tool: null, reason: EDITORS },
  'presets.undo': { action: null, tool: null, reason: EDITORS },
  'config.show': { action: null, tool: null, reason: CLIENT },
  'settings.list': { action: null, tool: null, reason: CLIENT },
  'settings.set': { action: null, tool: null, reason: HUMAN },
  'settings.reset': { action: null, tool: null, reason: HUMAN },
  'settings.undo': { action: null, tool: null, reason: HUMAN },
  'instructions.list': { action: null, tool: null, reason: CLIENT },
  'instructions.show': { action: null, tool: null, reason: CLIENT },
  'instructions.save': { action: null, tool: null, reason: HUMAN },
  'instructions.rename': { action: null, tool: null, reason: HUMAN },
  'instructions.delete': { action: null, tool: null, reason: HUMAN },
  'harness.loginStatus': { action: null, tool: null, reason: CLIENT },
  'harness.login': { action: null, tool: null, reason: HUMAN },
  'harness.loginCancel': { action: null, tool: null, reason: HUMAN },
  'keys.set': { action: null, tool: null, reason: HUMAN },
  'keys.reveal': { action: null, tool: null, reason: HUMAN },
  'apply.enqueue': { action: null, tool: 'agent_apply' },
  'apply.status': {
    action: 'applies.status',
    tool: null,
    reason: 'agent_apply answers with where each apply stands',
  },
  'apply.unapply': { action: null, tool: 'agent_apply' },
  'apply.commit': { action: null, tool: 'agent_commit' },
  'apply.resolve': { action: null, tool: 'unblock' },
  'ref.add': { action: 'references.add', tool: 'ref_add' },
  'ref.list': { action: 'references.list', tool: 'ref_list' },
  'ref.remove': { action: 'references.remove', tool: 'ref_remove' },
  'spec.list': {
    action: 'specs.panel',
    tool: null,
    reason: "The user's view of the spec folders; a main has their map and spec_read",
  },
  'spec.attach': {
    action: 'specs.add',
    tool: null,
    reason: 'What is attached is the choice of the user',
  },
  'spec.detach': {
    action: 'specs.remove',
    tool: null,
    reason: 'What is attached is the choice of the user',
  },
  'spec.undetach': {
    action: 'specs.undetach',
    tool: null,
    reason: 'What is attached is the choice of the user',
  },
  'spec.move': {
    action: 'specs.add',
    tool: null,
    reason: 'What is attached is the choice of the user',
  },
  'spec.read': {
    action: 'specs.show',
    tool: null,
    reason: 'Notes no read; a main reads with spec_read',
  },
  'spec.summary': {
    action: 'specs.summary',
    tool: null,
    reason: "The user's view of the spec folders; a main has their map and spec_read",
  },
  'spec.reattach': {
    action: 'specs.reattach',
    tool: null,
    reason: 'What is attached is the choice of the user',
  },
  'spec.forget': {
    action: 'specs.forget',
    tool: null,
    reason: 'What is attached is the choice of the user',
  },
  'spec.restore': {
    action: 'specs.restore',
    tool: null,
    reason: 'What is attached is the choice of the user',
  },
};

// A main's tools with no method, read the other way: why a client does not need them.
export const TOOLS_WITHOUT_METHOD: Readonly<Record<string, string>> = {
  table_set: "The Main line is the main's own; clients read it from the changes feed",
  table_clear: "The Main line is the main's own; clients read it from the changes feed",
  job_start: "The main writes the steps; a client's job comes from a plan it approves",
  job_destination:
    'The session follows what the user asks in words; a client shows the destination',
  job_allow: 'The main quotes what the user typed; a client only cancels it',
  launch_propose:
    "The main's own idea of a launch; a client has launch.request, and agent.next for a Spawn",
  session_resume_info: "A text recap for the main's context; a client reads state.snapshot",
  agent_step:
    "Code domain until step 5: the steps of a delivery the server does not apply stay the main's. Its later steps are agent.later, its sent_back step a client's agent.next send-back",
};
