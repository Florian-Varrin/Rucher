import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { withoutSessionEnv } from '@rucher/core';
import {
  type ChatTarget as MessageTarget,
  type Client,
  createClient,
  ERROR_CODES,
  type EventPayload,
  isTimeout,
  type MethodResult,
  parseChatInput,
  type PermissionQuestion,
  PROTOCOL_VERSION,
  ProtocolError,
  protocolMismatch,
  type ProtocolMismatchData,
} from '@rucher/protocol';
import { connectOrSpawn, connectSocket, socketTransport } from '@rucher/protocol/node';
import { runningServer, serverLogPath, serverSocketPath } from '@rucher/system';
import packageJson from '../../package.json' with { type: 'json' };
import { rucherInjection } from '../injection.ts';
import type { Io } from '../io.ts';
import { CliError } from '../session.ts';

type StopResult = MethodResult<'server.stop'>;

const CLIENT = { name: 'rucher-cli', version: packageJson.version };

// The server brings the Agent SDK: hooks and the MCP server never load it.
const serverPackage = () => import('@rucher/server');

async function spawnServer(io: Io): Promise<void> {
  if (runningServer(io.env)?.updating) {
    throw new CliError('Rucher is being updated: the server starts again once it is done');
  }
  const claude = (await serverPackage()).findClaudeCode(io.env);
  if (claude.warning) io.stderr(`warning: ${claude.warning}\n`);
  const self = rucherInjection();
  const logPath = serverLogPath(io.env);
  mkdirSync(dirname(logPath), { recursive: true });
  // A server that dies before it opens its log still leaves its error there.
  const log = openSync(logPath, 'a');
  try {
    const child = spawn(self.command, [...self.args, 'server', 'run'], {
      detached: true,
      stdio: ['ignore', 'ignore', log],
      env: withoutSessionEnv(io.env),
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}

const STOP_WAIT_MS = 15_000;

// A server only answers its own protocol; `server.stop` is the same in all of them.
export async function stopSpeaking(
  io: Io,
  protocolVersion: number,
  force: boolean,
): Promise<StopResult> {
  const socket = await connectSocket(serverSocketPath(io.env));
  const client = createClient(socketTransport(socket));
  try {
    await client.request('initialize', { protocolVersion, client: CLIENT });
    return await client.request('server.stop', { force });
  } finally {
    client.close();
  }
}

async function serverGone(io: Io): Promise<void> {
  const deadline = Date.now() + STOP_WAIT_MS;
  while (runningServer(io.env)) {
    if (Date.now() > deadline) throw new CliError('The Rucher server did not stop in time');
    await sleep(50);
  }
}

// A server left by an earlier version is replaced, unless that would close open sessions.
async function replaceOlder(io: Io, mismatch: ProtocolMismatchData): Promise<void> {
  const { stopping, runners } = await stopSpeaking(io, mismatch.server, false);
  if (!stopping) {
    throw new CliError(
      `The running Rucher server is older than this CLI (protocol ${mismatch.server}, not ${PROTOCOL_VERSION}) and has ${runners} session(s) open`,
      '`rucher server stop --force` closes them, `rucher resume` reopens them',
    );
  }
  await serverGone(io);
  io.stderr('The running Rucher server was older than this CLI: restarted\n');
}

export async function connectServer(
  io: Io,
  start: boolean,
  spawnNew: () => Promise<void> = () => spawnServer(io),
): Promise<Client> {
  const open = () =>
    connectOrSpawn({
      socketPath: serverSocketPath(io.env),
      clientInfo: CLIENT,
      ...(start ? { spawn: spawnNew } : {}),
    });
  const logPath = serverLogPath(io.env);
  const logged = sizeOf(logPath);
  try {
    return await open().catch(async (error: unknown) => {
      const mismatch = protocolMismatch(error);
      if (!start || !mismatch || mismatch.server > PROTOCOL_VERSION) throw error;
      await replaceOlder(io, mismatch).catch((refusal: Error) => {
        refusal.cause ??= error;
        throw refusal;
      });
      return open();
    });
  } catch (error) {
    if (!start || !isUnavailable(error)) throw error;
    throw new CliError(
      `The Rucher server did not start: ${saidSince(logPath, logged) ?? (error as Error).message}`,
      `see its log: ${logPath}`,
    );
  }
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

// The refusal a server that died at start wrote, with its hint.
function saidSince(path: string, offset: number): string | undefined {
  try {
    const added = readFileSync(path).subarray(offset).toString();
    const last = [...added.matchAll(/^error: /gm)].at(-1);
    return last && added.slice(last.index + last[0].length).trimEnd();
  } catch {
    return undefined;
  }
}

const ANSWER_WAIT_MS = 5_000;

// Asks the running server, without waiting long for one that is stuck.
export function askServer(io: Io, timeoutMs = ANSWER_WAIT_MS): Promise<Client> {
  return connectOrSpawn({
    socketPath: serverSocketPath(io.env),
    clientInfo: CLIENT,
    timeoutMs,
  });
}

function isUnavailable(error: unknown): boolean {
  return error instanceof ProtocolError && error.code === ERROR_CODES.SERVER_UNAVAILABLE;
}

// Built beside the CLI's own chunks; from the sources the adapter finds its own.
function grokScripts(): { worker: string; hookScript: string } | undefined {
  const built = (name: string) => fileURLToPath(new URL(`./${name}.mjs`, import.meta.url));
  const scripts = { worker: built('grok-worker'), hookScript: built('grok-hook') };
  return existsSync(scripts.worker) ? scripts : undefined;
}

export async function serverRun(io: Io): Promise<number> {
  const scripts = grokScripts();
  const server = await (
    await serverPackage()
  ).runServer({
    env: io.env,
    version: packageJson.version,
    rucher: [process.execPath, ...process.execArgv, process.argv[1]!],
    ...(scripts ? { grokScripts: scripts } : {}),
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    // Ctrl+C is the user's own stop; a shutting down machine sends SIGTERM.
    process.once(signal, () => void server.stop({ signal: signal === 'SIGTERM' }));
  }
  await server.stopped;
  return 0;
}

export async function serverStart(io: Io, json: boolean): Promise<number> {
  const running = runningServer(io.env);
  let client: Client;
  try {
    client = await connectServer(io, true);
  } catch (error) {
    // A server that stays, newer or with sessions open, is the one to talk to: the app decides.
    const mismatch = protocolMismatch(error) ?? protocolMismatch((error as Error).cause);
    if (!running || !mismatch) throw error;
    const socketPath = serverSocketPath(io.env);
    io.stdout(
      json
        ? `${JSON.stringify({ running: true, started: false, socketPath, protocolVersion: mismatch.server })}\n`
        : `already running, on protocol ${mismatch.server} (this CLI speaks ${PROTOCOL_VERSION}): ${socketPath}\n`,
    );
    return 0;
  }
  const status = await client.request('server.status', {});
  client.close();
  const reused = running?.pid === status.pid;
  io.stdout(
    json
      ? `${JSON.stringify({ running: true, started: !reused, ...status }, null, 2)}\n`
      : `${reused ? 'already running' : 'started'}: pid ${status.pid}, ${status.socketPath}\n`,
  );
  // A fresh start already warned before spawning.
  if (reused && status.harness?.warning) io.stderr(`warning: ${status.harness.warning}\n`);
  return 0;
}

export function versionInfo(io: Io, json: boolean): number {
  io.stdout(
    json
      ? `${JSON.stringify({
          version: packageJson.version,
          protocolVersion: PROTOCOL_VERSION,
          appVersion: packageJson.appVersion,
        })}\n`
      : `${packageJson.version}\n`,
  );
  return 0;
}

export async function serverStatus(io: Io, json: boolean): Promise<number> {
  let client: Client;
  try {
    client = await askServer(io);
  } catch (error) {
    const mismatch = protocolMismatch(error);
    if (mismatch) return otherProtocolStatus(io, mismatch, json);
    const server = unanswering(io, error);
    if (server) {
      io.stdout(
        json
          ? `${JSON.stringify({ running: true, answering: false, pid: server.pid })}\n`
          : `${unansweringText(server.pid)}\n`,
      );
      return 0;
    }
    if (!isUnavailable(error)) throw error;
    io.stdout(json ? `${JSON.stringify({ running: false })}\n` : 'not running\n');
    return 1;
  }
  const status = await client.request('server.status', {});
  client.close();
  if (json) {
    io.stdout(`${JSON.stringify({ running: true, ...status }, null, 2)}\n`);
    return 0;
  }
  io.stdout(
    [
      `running: pid ${status.pid}, version ${status.version}, since ${status.startedAt}`,
      `socket: ${status.socketPath}`,
      ...(status.mcp ? [`mcp: ${status.mcp.url}`] : []),
      `log: ${status.logPath}`,
      ...(status.harness ? [harnessLine(status.harness)] : []),
      ...(status.machine?.text ? [`machine: ${status.machine.text}`] : []),
      ...(status.machine?.warning ? [status.machine.warning] : []),
      ...(status.room ? [`room: ${status.room.text}`] : []),
      `clients: ${status.clients}, sessions: ${status.runners}`,
      ...status.sessions.map((session) => `  ${session.name ?? session.id}`),
    ].join('\n') + '\n',
  );
  if (status.harness?.warning) io.stderr(`warning: ${status.harness.warning}\n`);
  return 0;
}

// Holds the lock without listening, or listens without answering: starting, stopping or stuck.
function unanswering(io: Io, error: unknown) {
  if (!isUnavailable(error) && !isTimeout(error)) return undefined;
  const lock = runningServer(io.env);
  return lock?.updating ? undefined : lock;
}

function unansweringText(pid: number): string {
  return `running: pid ${pid} does not answer. It may be starting or stopping: wait a minute. If it still does not answer, it is stuck: \`kill -9 ${pid}\` ends it, \`rucher resume\` reopens its sessions`;
}

// Only what the refusal of its handshake tells: it answers nothing else to this protocol.
function otherProtocolStatus(io: Io, mismatch: ProtocolMismatchData, json: boolean): number {
  const { server: protocolVersion, version, runners } = mismatch;
  const pid = runningServer(io.env)?.pid;
  const socketPath = serverSocketPath(io.env);
  io.stdout(
    json
      ? `${JSON.stringify({ running: true, pid, version, protocolVersion, runners, socketPath })}\n`
      : [
          `running: ${pid ? `pid ${pid}, ` : ''}${version ? `version ${version}, ` : ''}protocol ${protocolVersion} (this CLI speaks ${PROTOCOL_VERSION})`,
          `socket: ${socketPath}`,
          ...(runners === undefined ? [] : [`sessions: ${runners}`]),
        ].join('\n') + '\n',
  );
  return 0;
}

function harnessLine(harness: NonNullable<MethodResult<'server.status'>['harness']>): string {
  return `${harness.id}: ${harness.version ?? 'unknown version'} (${harness.source}, minimum ${harness.minimum ?? 'none'}), ${harness.path}`;
}

export async function serverStop(io: Io, force: boolean): Promise<number> {
  let result: StopResult;
  try {
    const client = await askServer(io);
    result = await client.request('server.stop', { force });
    client.close();
    // A start made right after would find the closing server and leave none.
    if (result.stopping) await serverGone(io);
  } catch (error) {
    const mismatch = protocolMismatch(error);
    if (mismatch) result = await stopSpeaking(io, mismatch.server, force);
    else {
      const server = unanswering(io, error);
      if (server) {
        io.stderr(`nothing was stopped\n${unansweringText(server.pid)}\n`);
        return 1;
      }
      if (!isUnavailable(error)) throw error;
      io.stdout('not running\n');
      return 0;
    }
  }
  if (result.stopping) {
    io.stdout(result.runners ? `stopping, closing ${result.runners} session(s)\n` : 'stopping\n');
    return 0;
  }
  io.stderr(`${result.runners} session(s) still open: --force closes them\n`);
  return 1;
}

// A number picks that option, several comma-separated numbers pick as many; anything else is the
// answer itself.
function answerOf(item: PermissionQuestion['questions'][number], text: string): string | string[] {
  const picks = text.split(',').map((part) => item.options[Number(part.trim()) - 1]?.label);
  const picked = picks.every((label) => label !== undefined) ? (picks as string[]) : null;
  if (!picked) return text;
  return item.multiSelect ? picked : picked[0]!;
}

export interface ChatInput {
  lines: AsyncIterable<string>;
  prompt(): void;
  close(): void;
}

function terminalInput(): ChatInput {
  const lines = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  return { lines, prompt: () => lines.prompt(), close: () => lines.close() };
}

export interface ChatTarget {
  session?: string | undefined;
  create?: { workspace: string; name?: string | undefined; temp: boolean } | undefined;
}

// A minimal terminal client for a server session.
export async function serverChat(
  io: Io,
  target: ChatTarget,
  input: ChatInput = terminalInput(),
): Promise<number> {
  const client = await connectServer(io, true);
  const summary = target.create
    ? (
        await client.request('session.create', {
          workspace: target.create.workspace,
          ...(target.create.name ? { name: target.create.name } : {}),
          kind: target.create.temp ? 'temp' : 'active',
        })
      ).session
    : (await client.request('session.resume', { session: target.session! })).session;
  const session = summary.id;
  io.stdout(
    `session ${summary.name ?? session.slice(0, 8)} (${summary.workspace}): /quit to leave, the session stays open in the server\n`,
  );
  const say = chatPrinter(io);
  const permissions: {
    id: string;
    tool: string;
    line: string;
    question?: PermissionQuestion | undefined;
    agent?: string | undefined;
    sessionGrants?: string[] | undefined;
  }[] = [];
  let answering = null as {
    id: string;
    index: number;
    answers: Record<string, string | string[]>;
  } | null;
  const askQuestion = (agent: string | undefined, question: PermissionQuestion, index: number) => {
    const item = question.questions[index]!;
    say.line(
      agent,
      `${item.header ? `[${item.header}] ` : ''}${item.text}${item.multiSelect ? ' (numbers, comma-separated)' : ''}`,
    );
    item.options.forEach((option, position) => {
      say.line(
        agent,
        `  ${position + 1}. ${option.label}${option.description ? `: ${option.description}` : ''}`,
      );
    });
  };
  // Only the head of the queue is on the screen: a typed line answers it and nothing else.
  const announce = (permission: (typeof permissions)[number]) => {
    if (permission.question) {
      say.line(permission.agent, `${permission.tool}: answer each question, or type n to skip.`);
      askQuestion(permission.agent, permission.question, 0);
      return;
    }
    if (permission.tool === 'AskUserQuestion') {
      say.line(permission.agent, 'AskUserQuestion without a readable question: type n to skip.');
      return;
    }
    const session = permission.sessionGrants?.length ? permission.sessionGrants : undefined;
    say.line(permission.agent, `allow ${permission.line}? (${session ? 'y/s/n' : 'y/n'})`);
    if (session)
      say.line(permission.agent, `  s: also allow for the session: ${session.join(', ')}`);
  };
  const asked = (permission: (typeof permissions)[number]) => {
    if (permissions.some((item) => item.id === permission.id)) return;
    permissions.push(permission);
    if (permissions.length === 1) announce(permission);
  };
  const advance = () => {
    if (permissions[0]) announce(permissions[0]);
  };
  const streamed = new Set<string>();
  client.on('chat.delta', (event) => {
    if (event.session !== session) return;
    streamed.add(event.messageId);
    say(event.agent, event.text);
  });
  client.on('chat.message', (event) => {
    if (event.session !== session || event.role !== 'assistant') return;
    say(event.agent, streamed.has(event.messageId) ? '\n' : `${event.text}\n`);
  });
  client.on('chat.tool', (event) => {
    if (event.session === session && event.status === 'started') {
      say.line(event.agent, `[${event.line}]`);
    }
  });
  client.on('permission.requested', (event) => {
    if (event.session === session) asked(event);
  });
  // Answered elsewhere, or settled by an interrupt: the next line is no longer its answer.
  client.on('permission.resolved', (event) => {
    const index = permissions.findIndex((item) => item.id === event.id);
    if (event.session !== session || index === -1) return;
    permissions.splice(index, 1);
    if (answering?.id === event.id) answering = null;
    say.line(event.agent, `[permission ${event.decision === 'allow' ? 'allowed' : 'denied'}]`);
    if (index === 0) advance();
  });
  client.on('turn.changed', (event) => {
    if (event.session !== session) return;
    if (event.turn === 'failed') say.line(event.agent, '[turn failed]');
    if (event.agent === undefined && (event.turn === null || event.turn === 'failed')) {
      input.prompt();
    }
  });
  client.on('agent.done', (event) => {
    if (event.session !== session) return;
    say.line(event.agent, agentEnd(event));
    input.prompt();
  });
  await client.request('state.subscribe', {});
  const { runners } = await client.request('state.snapshot', {});
  for (const runner of runners.filter((runner) => runner.session === session)) {
    for (const permission of runner.permissions) {
      asked({ ...permission, agent: runner.agent ?? undefined });
    }
  }
  const targetOf = async (text: string): Promise<{ target: MessageTarget; text: string }> => {
    if (!text.startsWith('@')) return { target: { to: 'main' }, text };
    const { agents } = await client.request('agent.list', { session });
    const parsed = parseChatInput(text, { agents: agents.map((agent) => agent.name) });
    return parsed.type === 'message' ? parsed : { target: { to: 'main' }, text };
  };
  input.prompt();
  for await (const line of input.lines) {
    const text = line.trim();
    if (text === '/quit') break;
    if (text === '/interrupt' || text.startsWith('/interrupt ')) {
      const { target } = await targetOf(text.slice('/interrupt'.length).trim());
      await client.request('chat.interrupt', { session, target });
      continue;
    }
    if (text === '/close') {
      await client.request('session.close', { session });
      break;
    }
    const head = permissions[0];
    if (head?.question) {
      if (/^n(o)?$/i.test(text)) {
        permissions.shift();
        answering = null;
        await client.request('permission.resolve', { id: head.id, decision: 'deny' });
        advance();
        continue;
      }
      if (answering?.id !== head.id) answering = { id: head.id, index: 0, answers: {} };
      const item = head.question.questions[answering.index]!;
      answering.answers[answering.index] = answerOf(item, text);
      answering.index += 1;
      if (answering.index < head.question.questions.length) {
        askQuestion(head.agent, head.question, answering.index);
        continue;
      }
      const { answers } = answering;
      permissions.shift();
      answering = null;
      await client.request('permission.resolve', { id: head.id, decision: 'allow', answers });
      advance();
      continue;
    }
    const pending = permissions.shift();
    if (pending) {
      if ((pending.question || pending.tool === 'AskUserQuestion') && /^y(es)?$/i.test(text)) {
        permissions.unshift(pending);
        say.line(pending.agent, `${pending.tool} needs answers: type n to skip.`);
        continue;
      }
      const forSession = (pending.sessionGrants?.length ?? 0) > 0 && /^s(ession)?$/i.test(text);
      const decision = forSession || /^y(es)?$/i.test(text) ? 'allow' : 'deny';
      await client.request('permission.resolve', {
        id: pending.id,
        decision,
        ...(forSession ? { scope: 'session' as const } : {}),
      });
      advance();
      continue;
    }
    const message = await targetOf(text);
    if (message.text === '') {
      input.prompt();
      continue;
    }
    await client.request('chat.send', { session, ...message });
  }
  input.close();
  client.close();
  return 0;
}

function agentEnd(event: EventPayload<'agent.done'>): string {
  if (event.blocked) return `[blocked: ${event.blocked.cause}]`;
  const produced = event.produced.length > 0 ? `, ${event.produced.join(', ')}` : '';
  return `[ended: ${event.status}${produced}]`;
}

// Lines of the runners as they interleave: an agent's lines carry its name, the main's none.
function chatPrinter(io: Io) {
  // The runner whose line is not finished: '' for the main.
  let open: string | null = null;
  const say = (agent: string | undefined, text: string) => {
    const source = agent ?? '';
    text.split('\n').forEach((part, index) => {
      if (index > 0 && (open === null || open === source)) {
        io.stdout('\n');
        open = null;
      }
      if (part === '') return;
      if (open !== null && open !== source) io.stdout('\n');
      if (open !== source && source) io.stdout(`[${source}] `);
      io.stdout(part);
      open = source;
    });
  };
  return Object.assign(say, {
    // A line of its own, even while a runner streams.
    line(agent: string | undefined, text: string) {
      if (open !== null) io.stdout('\n');
      open = null;
      say(agent, `${text}\n`);
    },
  });
}
