import { spawn, spawnSync } from 'node:child_process';
import {
  type Carnet,
  checkDetached,
  checkForkOptions,
  interactiveHolder,
  localProcesses,
  launchAbandoned,
  launchEnded,
  harnessLaunch,
  type LaunchPlan,
  launchStarted,
  type LiveSession,
  prepareFork,
  prepareNew,
  prepareResume,
  type SessionKind,
} from '@rucher/core';
import { loadGlobalConfig, resolveConfig } from '@rucher/config';
import { INTERFACES, type InterfaceId } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { rucherInjection } from '../injection.ts';
import type { Io } from '../io.ts';
import { CliError, findSession } from '../session.ts';

export interface CliLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  plan: LaunchPlan;
}

// A session the harness still runs elsewhere: opened as it is, never tracked as a new launch.
export interface AttachLaunch {
  attach: true;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface SplitArguments {
  own: string[];
  passthrough: string[];
}

export function splitPassthrough(rawArgs: readonly string[]): SplitArguments {
  const separator = rawArgs.indexOf('--');
  if (separator === -1) return { own: [...rawArgs], passthrough: [] };
  return { own: rawArgs.slice(0, separator), passthrough: rawArgs.slice(separator + 1) };
}

export function positionals(own: readonly string[]): string[] {
  return own.filter((argument) => !argument.startsWith('-'));
}

function harnessCommand(plan: LaunchPlan, passthrough: readonly string[] = []): CliLaunch {
  const command = harnessLaunch(plan.interface).command(plan, passthrough);
  return {
    command: command.command,
    args: command.args,
    cwd: plan.cwd,
    env: { ...plan.env, ...command.env },
    plan,
  };
}

export interface NewSessionOptions {
  kind: SessionKind;
  name?: string | undefined;
  passthrough?: readonly string[];
  model?: string | undefined;
}

// The flag wins over the `interface` key of the workspace, then the global config.
export function newSessionInterface(carnet: Carnet, io: Io, flag?: string): InterfaceId {
  if (flag !== undefined) {
    if (!(INTERFACES as readonly string[]).includes(flag)) {
      throw new CliError(`Unknown interface ${flag}`, `--interface ${INTERFACES.join(' or ')}`);
    }
    return flag as InterfaceId;
  }
  const resolved = resolveConfig({
    global: loadGlobalConfig(rucherPaths(io.env).config),
    workspace: carnet.workspace?.config,
  });
  return (resolved.values.get('interface') as InterfaceId | undefined) ?? 'claude-code';
}

export function planNew(carnet: Carnet, io: Io, options: NewSessionOptions): CliLaunch {
  const plan = prepareNew(carnet, {
    kind: options.kind,
    name: options.name,
    repoCwd: io.cwd,
    env: io.env,
    model: options.model,
    injection: rucherInjection(),
  });
  return harnessCommand(plan, options.passthrough);
}

export function planResume(
  carnet: Carnet,
  io: Io,
  reference: string,
  passthrough: readonly string[] = [],
  model?: string,
): CliLaunch {
  const session = findSession(carnet, reference);
  if (session.status === 'archived') io.stderr(`warning: session ${reference} is archived\n`);
  const { plan, notices } = prepareResume(carnet, session, io.env, {
    model,
    injection: rucherInjection(),
  });
  for (const notice of notices) io.stderr(notice);
  return harnessCommand(plan, passthrough);
}

export type LiveCheck = (sessionId: string) => LiveSession | undefined;

// Resuming a session the harness still runs would fail, or open it twice.
export function liveAttach(
  carnet: Carnet,
  io: Io,
  reference: string,
  live?: LiveCheck,
): AttachLaunch | undefined {
  const session = findSession(carnet, reference);
  checkDetached(session, localProcesses(io.env));
  const launch = harnessLaunch(session.interface);
  const found = (live ?? ((id) => launch.liveSession?.(id, io.env)))(session.id);
  if (!found) return undefined;
  const label = session.name ?? session.id.slice(0, 8);
  if (found.kind === 'interactive' || !launch.attachCommand) {
    throw new CliError(
      `Session ${label} is already open in another terminal`,
      `switch to that terminal, or branch a copy: rucher fork ${label}`,
    );
  }
  const command = launch.attachCommand(found.id);
  io.stderr(`${label} is running in the background: attaching\n`);
  return { attach: true, ...command, cwd: io.cwd };
}

export interface ForkOptions {
  name?: string | undefined;
  active?: boolean | undefined;
  passthrough?: readonly string[];
  model?: string | undefined;
}

export function planFork(
  carnet: Carnet,
  io: Io,
  reference: string,
  options: ForkOptions = {},
): CliLaunch {
  checkForkOptions(carnet, options);
  const parent = findSession(carnet, reference);
  const plan = prepareFork(carnet, parent, {
    name: options.name,
    active: options.active,
    env: io.env,
    model: options.model,
    injection: rucherInjection(),
  });
  return harnessCommand(plan, options.passthrough);
}

export function startLaunch(carnet: Carnet, launch: CliLaunch, pid?: number): void {
  if (pid !== undefined) {
    carnet.sessions.attach(launch.plan.sessionId, interactiveHolder(pid, new Date().toISOString()));
  }
  launchStarted(carnet, launch.plan);
}

export function finishLaunch(carnet: Carnet, launch: CliLaunch, pid?: number): void {
  const id = launch.plan.sessionId;
  if (pid !== undefined && carnet.sessions.get(id)) carnet.sessions.detach(id, pid);
  launchEnded(carnet, launch.plan);
}

export function abandonLaunch(carnet: Carnet, launch: CliLaunch): void {
  launchAbandoned(carnet, launch.plan);
}

// Spawned asynchronously so the child's pid is known while it runs. Ctrl-C reaches the child
// through the terminal; the launcher stays to detach it.
export async function runLaunch(
  launch: CliLaunch,
  env: NodeJS.ProcessEnv,
  started: (pid: number) => void,
): Promise<number> {
  const child = spawn(launch.command, launch.args, {
    cwd: launch.cwd,
    stdio: 'inherit',
    env: { ...env, ...launch.env },
  });
  const ignore = (): void => {};
  for (const signal of ['SIGINT', 'SIGQUIT'] as const) process.on(signal, ignore);
  try {
    return await new Promise<number>((resolve, reject) => {
      // Rejected only once the child is gone, so the error never prints over its terminal.
      let failure: { error: unknown } | undefined;
      child.once('error', reject);
      child.once('spawn', () => {
        try {
          started(child.pid!);
        } catch (error) {
          failure = { error };
          child.kill();
        }
      });
      child.once('exit', (code, signal) => {
        if (failure) reject(failure.error);
        else resolve(code ?? (signal ? 1 : 0));
      });
    });
  } finally {
    for (const signal of ['SIGINT', 'SIGQUIT'] as const) process.off(signal, ignore);
  }
}

export function spawnLaunch(launch: CliLaunch | AttachLaunch, env: NodeJS.ProcessEnv): number {
  const result = spawnSync(launch.command, launch.args, {
    cwd: launch.cwd,
    stdio: 'inherit',
    env: { ...env, ...launch.env },
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}
