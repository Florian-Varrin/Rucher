import type { Carnet } from '../carnet.ts';
import type { SessionEventType } from '../events.ts';
import {
  compactReminder,
  outsideRucherContext,
  OUTSIDE_RUCHER_NOTICE,
  RULES_UPDATED_NOTICE,
  rulesVersion,
} from '../prompt/prompt.ts';
import { hostById } from '../hosts/host.ts';
import { memoryMaxCharacters } from '../memory.ts';
import { memoryHalfLife } from '../notes.ts';
import { purgeDays } from '../purge.ts';
import { resumeSummary } from '../resume.ts';
import { type Reference, referenceLine } from '../references.ts';
import type { HookEnv, HookSessionPayload, Session } from '../sessions.ts';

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

// A fork gets a new id from the host; the launcher's env still carries the parent's.
function adoptFork(carnet: Carnet, session: Session, env: HookEnv): Session {
  const parentId = env.RUCHER_SESSION_ID;
  if (!parentId || parentId === session.id || !carnet.sessions.get(parentId)) return session;
  let fork = carnet.sessions.setParent(session.id, parentId);
  const kind = env.RUCHER_SESSION_KIND;
  if (kind === 'active' || kind === 'temp') {
    fork = carnet.sessions.setKind(session.id, kind, env.RUCHER_SESSION_NAME || null);
  }
  return fork;
}

// Claude Code carrying the conversation on under a new id is the same session, not a fork:
// the new id takes the parent's name, agents, Main line and journal.
function adoptContinuation(carnet: Carnet, session: Session, env: HookEnv): Session | undefined {
  const parentId = env.RUCHER_SESSION_ID;
  const parent = parentId && parentId !== session.id ? carnet.sessions.get(parentId) : undefined;
  if (!parent) return undefined;
  const hostEnv = env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR } : {};
  const launch = hostById(session.host).launch;
  if (!launch?.continues(parent, session.id, hostEnv)) return undefined;
  let merged = carnet.sessions.merge(parent.id, session.id).session;
  merged = carnet.sessions.recordPromptVersion(merged.id, parent.promptVersion);
  return parent.parentId ? carnet.sessions.setParent(merged.id, parent.parentId) : merged;
}

// A fork inherits its parent's conversation, notes included; a resumed transcript still holds them.
function startMemory(
  carnet: Carnet,
  session: Session,
  source: string,
  env: HookEnv,
): string | undefined {
  const options = {
    maxCharacters: memoryMaxCharacters(env.RUCHER_MEMORY_MAX_CHARACTERS),
    halfLifeDays: memoryHalfLife(env.RUCHER_MEMORY_HALF_LIFE_DAYS),
  };
  if (source === 'startup' || source === 'clear' || source === 'compact') {
    return carnet.memory.atStart(session, options);
  }
  return undefined;
}

export function invalidConfigNotice(problem: string): string {
  return `rucher: workspace config ignored, cold agents refused until it is fixed (rucher config check): ${problem}`;
}

const LISTED_REFERENCES = 10;

// The documents are a hint; the resume line, notes and notices must still reach the session.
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
  session = carnet.sessions.setStatus(session.id, 'running');
  // A compaction happens inside a turn; any other start follows a turn that may have died unseen.
  if (source !== 'compact') carnet.turn.end(session.id);
  carnet.sessions.purge(session.id, purgeDays(env.RUCHER_PURGE_DAYS));
  carnet.changes.purge();

  const promptEnv = { RUCHER_HOME: env.RUCHER_HOME };
  const launchedVersion = env.RUCHER_PROMPT_VERSION || null;
  const contextParts: string[] = [];
  const notices: string[] = [];
  if (hostById(session.host).hooks?.rendersSystemPrompt(source)) {
    session = carnet.sessions.recordPromptVersion(session.id, launchedVersion);
  }
  if (source === 'resume') contextParts.push(resumeSummary(carnet, session));
  if (source === 'compact' || source === 'clear') {
    const digest = carnet.status.digest(session);
    if (digest) contextParts.push(digest);
  }
  const memory = startMemory(carnet, session, source, env);
  if (memory) contextParts.push(memory);
  const references = referencesContext(carnet, session.id);
  if (references) contextParts.push(references);
  if (source === 'compact' && !launchedVersion) {
    contextParts.push(compactReminder(carnet.workspace, promptEnv));
  } else if (!env.RUCHER_SESSION_ID && !session.promptVersion) {
    contextParts.push(outsideRucherContext(carnet.workspace, promptEnv));
    notices.push(OUTSIDE_RUCHER_NOTICE);
  } else if (
    session.promptVersion &&
    session.promptVersion !== rulesVersion(carnet.workspace, promptEnv)
  ) {
    notices.push(RULES_UPDATED_NOTICE);
  }
  const configProblem = carnet.workspace?.configProblem;
  if (configProblem) notices.push(invalidConfigNotice(configProblem));
  const additionalContext = contextParts.length ? contextParts.join('\n\n') : undefined;
  return { session, contextParts, notices, ...(additionalContext ? { additionalContext } : {}) };
}
