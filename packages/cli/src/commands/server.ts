import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { withoutSessionEnv } from '@rucher/core';
import { type Client, ERROR_CODES, type MethodResult, ProtocolError } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { runningServer, serverLogPath, serverSocketPath } from '@rucher/system';
import packageJson from '../../package.json' with { type: 'json' };
import { rucherInjection } from '../injection.ts';
import type { Io } from '../io.ts';
import { CliError } from '../session.ts';

const CLIENT = { name: 'rucher-cli', version: packageJson.version };

// The server brings the Agent SDK: hooks and the MCP server never load it.
const serverPackage = () => import('@rucher/server');

async function spawnServer(io: Io): Promise<void> {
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

export async function connectServer(io: Io, start: boolean): Promise<Client> {
  try {
    return await connectOrSpawn({
      socketPath: serverSocketPath(io.env),
      clientInfo: CLIENT,
      ...(start ? { spawn: () => spawnServer(io) } : {}),
    });
  } catch (error) {
    if (!start || !isUnavailable(error)) throw error;
    throw new CliError(
      `The Rucher server did not start: ${(error as Error).message}`,
      `see its log: ${serverLogPath(io.env)}`,
    );
  }
}

function isUnavailable(error: unknown): boolean {
  return error instanceof ProtocolError && error.code === ERROR_CODES.SERVER_UNAVAILABLE;
}

export async function serverRun(io: Io): Promise<number> {
  const server = await (
    await serverPackage()
  ).runServer({ env: io.env, version: packageJson.version });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void server.stop());
  }
  await server.stopped;
  return 0;
}

export async function serverStart(io: Io): Promise<number> {
  const running = runningServer(io.env);
  const client = await connectServer(io, true);
  const status = await client.request('server.status', {});
  client.close();
  io.stdout(
    `${running ? 'already running' : 'started'}: pid ${status.pid}, ${status.socketPath}\n`,
  );
  // A fresh start already warned before spawning.
  if (running && status.harness?.warning) io.stderr(`warning: ${status.harness.warning}\n`);
  return 0;
}

export async function serverStatus(io: Io, json: boolean): Promise<number> {
  let client: Client;
  try {
    client = await connectServer(io, false);
  } catch (error) {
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
      `clients: ${status.clients}, sessions: ${status.runners}`,
      ...status.sessions.map((session) => `  ${session.name ?? session.id}`),
    ].join('\n') + '\n',
  );
  if (status.harness?.warning) io.stderr(`warning: ${status.harness.warning}\n`);
  return 0;
}

function harnessLine(harness: NonNullable<MethodResult<'server.status'>['harness']>): string {
  return `${harness.id}: ${harness.version ?? 'unknown version'} (${harness.source}, minimum ${harness.minimum ?? 'none'}), ${harness.path}`;
}

export async function serverStop(io: Io, force: boolean): Promise<number> {
  let client: Client;
  try {
    client = await connectServer(io, false);
  } catch (error) {
    if (!isUnavailable(error)) throw error;
    io.stdout('not running\n');
    return 0;
  }
  const result = await client.request('server.stop', { force });
  client.close();
  if (result.stopping) {
    io.stdout(result.runners ? `stopping, closing ${result.runners} session(s)\n` : 'stopping\n');
    return 0;
  }
  io.stderr(`${result.runners} session(s) still open: --force closes them\n`);
  return 1;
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
  const permissions: string[] = [];
  const asked = (permission: { id: string; tool: string; input: unknown }) => {
    if (permissions.includes(permission.id)) return;
    permissions.push(permission.id);
    io.stdout(`\nallow ${permission.tool} ${JSON.stringify(permission.input)}? (y/n)\n`);
  };
  const streamed = new Set<string>();
  client.on('chat.delta', (event) => {
    if (event.session !== session) return;
    streamed.add(event.messageId);
    io.stdout(event.text);
  });
  client.on('chat.message', (event) => {
    if (event.session !== session || event.role !== 'assistant') return;
    if (!streamed.has(event.messageId)) io.stdout(event.text);
    io.stdout('\n');
  });
  client.on('chat.tool', (event) => {
    if (event.session === session && event.status === 'started') io.stdout(`[${event.name}]\n`);
  });
  client.on('permission.requested', (event) => {
    if (event.session === session) asked(event);
  });
  // Answered elsewhere, or settled by an interrupt: the next line is no longer its answer.
  client.on('permission.resolved', (event) => {
    const index = permissions.indexOf(event.id);
    if (event.session !== session || index === -1) return;
    permissions.splice(index, 1);
    io.stdout(`[permission ${event.decision === 'allow' ? 'allowed' : 'denied'}]\n`);
  });
  client.on('turn.changed', (event) => {
    if (event.session !== session) return;
    if (event.turn === 'failed') io.stdout('[turn failed]\n');
    if (event.turn === null || event.turn === 'failed') input.prompt();
  });
  await client.request('state.subscribe', {});
  const { runners } = await client.request('state.snapshot', {});
  for (const permission of runners.find((runner) => runner.session === session)?.permissions ??
    []) {
    asked(permission);
  }
  input.prompt();
  for await (const line of input.lines) {
    const text = line.trim();
    if (text === '/quit') break;
    if (text === '/interrupt') {
      await client.request('chat.interrupt', { session, target: { to: 'main' } });
      continue;
    }
    if (text === '/close') {
      await client.request('session.close', { session });
      break;
    }
    const pending = permissions.shift();
    if (pending) {
      const decision = /^y(es)?$/i.test(text) ? 'allow' : 'deny';
      await client.request('permission.resolve', { id: pending, decision });
      continue;
    }
    if (text === '') {
      input.prompt();
      continue;
    }
    await client.request('chat.send', { session, target: { to: 'main' }, text });
  }
  input.close();
  client.close();
  return 0;
}
