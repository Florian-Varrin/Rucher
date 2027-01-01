import { harnessDialect } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import type { SessionEventType } from '@rucher/carnet';
import { RULES_UPDATED_NOTICE, rulesVersion } from '../prompt/prompt.ts';
import { interfaceById } from '../harnesses/registry.ts';
import { purgeDays } from '@rucher/carnet';
import { resumeSummary } from '../resume.ts';
import { takeOldWorkflowsWarning, takeRemovedRunsNotice } from '../removed-workflows.ts';
import { specMap } from '../spec-map.ts';
import { type Reference } from '@rucher/carnet';
import { referenceLine } from '@rucher/render';
import type { HookEnv, HookSessionPayload, Session } from '@rucher/carnet';
import { allowedPickLine } from '../config.ts';

export interface SessionStartResult {
  session: Session;
  additionalContext?: string;
  contextParts: string[];
  notices: string[];
}

const SOURCE_EVENTS: Readonly<Record<string, SessionEventType>> = {
  startup: 'session.started',
  resume: 'session.resumed',
  fork: 'session.forked',
};

// A fork made inside the harness gets a new id; the launcher's env still carries the parent's.
// A fork launched by rucher already has its row, with its parent.
function adoptFork(carnet: Carnet, session: Session, env: HookEnv): Session {
  const parentId = env.RUCHER_SESSION_ID;
  if (session.parentId || !parentId || parentId === session.id) return session;
  return carnet.sessions.get(parentId) ? carnet.sessions.setParent(session.id, parentId) : session;
}

// The harness carrying the conversation on under a new id is the same session, not a fork:
// the new id takes the parent's name, agents, Main line and journal.
function adoptContinuation(carnet: Carnet, session: Session, env: HookEnv): Session | undefined {
  const parentId = env.RUCHER_SESSION_ID;
  const parent = parentId && parentId !== session.id ? carnet.sessions.get(parentId) : undefined;
  if (!parent) return undefined;
  const launch = interfaceById(session.interface).launch;
  if (!launch?.continues(parent, session.id, env.harnessEnv ?? {})) return undefined;
  let merged = carnet.sessions.merge(parent.id, session.id).session;
  merged = carnet.sessions.recordPromptVersion(merged.id, parent.promptVersion);
  return parent.parentId ? carnet.sessions.setParent(merged.id, parent.parentId) : merged;
}

export function invalidConfigNotice(problem: string): string {
  return `rucher: workspace config ignored, cold agents refused until it is fixed (rucher config check): ${problem}`;
}

const LISTED_REFERENCES = 10;

// The documents are a hint; the resume line and notices must still reach the session.
function listedReferences(carnet: Carnet, session: string): Reference[] {
  try {
    return carnet.references.list(session);
  } catch {
    return [];
  }
}

function referencesContext(carnet: Carnet, session: string): string | undefined {
  const references = listedReferences(carnet, session);
  if (!references.length) return undefined;
  const more = references.length > LISTED_REFERENCES ? ', ref_list for the rest' : '';
  return [
    `Reference documents of this session (${references.length}${more}), read them when the work needs them:`,
    ...references.slice(0, LISTED_REFERENCES).map((reference) => `  ${referenceLine(reference)}`),
  ].join('\n');
}

// The session state a conversation lacks after a start, a resume, a compaction or a clear.
// `reserved` is the length of what the caller adds to these parts.
export function sessionContext(
  carnet: Carnet,
  session: Session,
  source: string,
  reserved = 0,
): string[] {
  const parts: string[] = [];
  const allowed = allowedPickLine(carnet.env, carnet.workspace);
  if (allowed) parts.push(allowed);
  if (source === 'resume') parts.push(resumeSummary(carnet, session));
  if (source === 'compact' || source === 'clear') {
    const digest = carnet.status.digest(session);
    if (digest) parts.push(digest);
  }
  const references = referencesContext(carnet, session.id);
  if (references) parts.push(references);
  // Each part, and what is added, takes a blank line.
  const used = parts.reduce((sum, part) => sum + part.length + 2, reserved ? reserved + 2 : 0);
  const specs = specMap(
    carnet,
    session.id,
    undefined,
    harnessDialect(session.harness).hookContextLimit - used,
  );
  if (specs) parts.push(specs);
  try {
    carnet.specs.noteMapGiven(session.id);
  } catch {
    // A workspace's folders badly written: the map said so.
  }
  return parts;
}

export function handleSessionStart(
  carnet: Carnet,
  payload: HookSessionPayload,
  env: HookEnv,
): SessionStartResult {
  let session = carnet.sessions.upsertFromHook(payload, env);
  let source = payload.source ?? '';
  if (source === 'fork') {
    const continued = adoptContinuation(carnet, session, env);
    if (continued) {
      session = continued;
      source = 'resume';
    } else {
      session = adoptFork(carnet, session, env);
    }
  }
  const event = SOURCE_EVENTS[source];
  if (event) carnet.events.log(session.id, { type: event });
  if (source === 'resume') carnet.sessions.clearChosenAge(session.id);
  session = carnet.sessions.setStatus(session.id, 'running');
  // A start or a resume may switch the model (`--model`); a compaction or a clear keeps it.
  if (payload.model) {
    const keepModel = source !== 'startup' && source !== 'resume';
    carnet.sessions.recordRun(session.id, { model: payload.model, keepModel });
  }
  // A compaction happens inside a turn; any other start follows a turn that may have died unseen.
  if (source !== 'compact') carnet.turn.end(session.id);
  carnet.sessions.purge(session.id, purgeDays(env.RUCHER_PURGE_DAYS));
  carnet.changes.purge();
  carnet.agentLines.purge();
  carnet.replies.purge();
  carnet.loadJournal.purge();
  carnet.sessions.sweepAged();

  const promptEnv = { RUCHER_HOME: env.RUCHER_HOME };
  const launchedVersion = env.RUCHER_PROMPT_VERSION || null;
  const contextParts: string[] = [];
  const notices: string[] = [];
  if (interfaceById(session.interface).hooks?.rendersSystemPrompt(source)) {
    session = carnet.sessions.recordPromptVersion(session.id, launchedVersion);
  }
  contextParts.push(...sessionContext(carnet, session, source));
  const left = takeRemovedRunsNotice(carnet, session.id);
  if (left) contextParts.push(left);
  if (
    session.promptVersion &&
    session.promptVersion !== rulesVersion(carnet.workspace, promptEnv)
  ) {
    notices.push(RULES_UPDATED_NOTICE);
  }
  const configProblem = carnet.workspace?.configProblem;
  if (configProblem) notices.push(invalidConfigNotice(configProblem));
  const oldFiles = takeOldWorkflowsWarning(
    carnet.env,
    'session',
    carnet.workspace ? [carnet.workspace] : [],
  );
  if (oldFiles) {
    notices.push(oldFiles);
    contextParts.push(oldFiles);
  }
  const additionalContext = contextParts.length ? contextParts.join('\n\n') : undefined;
  return { session, contextParts, notices, ...(additionalContext ? { additionalContext } : {}) };
}
