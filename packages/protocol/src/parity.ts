import type { FinalMethodName } from './methods.ts';

// What a GUI does, a main does with a tool (parity): each final method names the action it calls
// (a path on the Carnet facade, or `runners.<method>` on the server) and the MCP tool a server
// main gets for it. A method with no tool says why.
export interface ParityEntry {
  action: string | null;
  tool: string | null;
  reason?: string;
}

const CLIENT = 'Client plumbing: a main has no use for it';
const HUMAN = "The human's gesture on a session, never a main's";

export const PARITY: Record<FinalMethodName, ParityEntry> = {
  initialize: { action: null, tool: null, reason: CLIENT },
  'server.status': { action: null, tool: null, reason: CLIENT },
  'server.stop': { action: null, tool: null, reason: CLIENT },
  'state.snapshot': {
    action: 'status.view',
    tool: null,
    reason: 'A client rebuilds its state from it; a main reads agent_list and session_resume_info',
  },
  'state.subscribe': { action: null, tool: null, reason: CLIENT },
  'workspace.list': { action: null, tool: null, reason: 'A main lives in one workspace' },
  'session.list': { action: 'sessions.list', tool: 'session_list' },
  'session.create': { action: 'runners.create', tool: null, reason: HUMAN },
  'session.resume': { action: 'runners.resume', tool: null, reason: HUMAN },
  'session.close': { action: 'runners.close', tool: null, reason: HUMAN },
  'agent.create': { action: 'agents.create', tool: 'agent_create' },
  'agent.list': { action: 'status.session', tool: 'agent_list' },
  'agent.report': { action: 'agents.summary', tool: 'agent_report' },
  'agent.promote': { action: 'agents.promoteWith', tool: 'agent_promote' },
  'agent.inject': { action: 'agents.inject', tool: 'agent_inject' },
  'agent.modify': { action: 'agents.modify', tool: 'agent_modify' },
  'agent.close': { action: 'agents.drop', tool: 'agent_drop' },
  'chat.send': { action: 'runners.send', tool: null, reason: "The human's message to the main" },
  'chat.interrupt': { action: 'runners.interrupt', tool: null, reason: HUMAN },
  'chat.history': { action: null, tool: null, reason: CLIENT },
  'questions.list': { action: 'questions.list', tool: 'agent_questions' },
  'questions.answer': { action: 'agents.answer', tool: 'agent_answer' },
  'findings.list': { action: 'findings.list', tool: 'review_findings' },
  'findings.decide': { action: 'findings.decideAndClose', tool: 'review_decide' },
  'permission.resolve': {
    action: 'runners.resolvePermission',
    tool: null,
    reason: "A permission is the human's gesture, or a rule's",
  },
  'config.show': { action: null, tool: null, reason: CLIENT },
};

// A main's tools with no method, read the other way: why a client does not need them.
export const TOOLS_WITHOUT_METHOD: Readonly<Record<string, string>> = {
  table_set: "The Main line is the main's own; clients read it from the changes feed",
  table_clear: "The Main line is the main's own; clients read it from the changes feed",
  queue_reorder: 'The order of Waiting on you has no method yet',
  session_new: 'A client names a session at session.create',
  session_drop: 'Archiving a session has no method yet',
  session_resume_info: "A text recap for the main's context; a client reads state.snapshot",
};
