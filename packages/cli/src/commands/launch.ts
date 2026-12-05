import { spawnSync } from 'node:child_process';
import {
  type Carnet,
  checkForkOptions,
  launchEnded,
  launchHost,
  type LaunchPlan,
  launchStarted,
  prepareFork,
  prepareNew,
  prepareResume,
  type SessionKind,
} from '@rucher/carnet';
import type { Io } from '../io.ts';
import { findSession } from '../session.ts';

export interface CliLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  plan: LaunchPlan;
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

function hostLaunch(plan: LaunchPlan, passthrough: readonly string[] = []): CliLaunch {
  const command = launchHost(plan.host).command(plan, passthrough);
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

export function planNew(carnet: Carnet, io: Io, options: NewSessionOptions): CliLaunch {
  const plan = prepareNew(carnet, {
    kind: options.kind,
    name: options.name,
    repoCwd: io.cwd,
    env: io.env,
    model: options.model,
  });
  return hostLaunch(plan, options.passthrough);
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
  const { plan, notices } = prepareResume(carnet, session, io.env, { model });
  for (const notice of notices) io.stderr(notice);
  return hostLaunch(plan, passthrough);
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
  });
  return hostLaunch(plan, options.passthrough);
}

export function startLaunch(carnet: Carnet, launch: CliLaunch): void {
  launchStarted(carnet, launch.plan);
}

export function finishLaunch(carnet: Carnet, launch: CliLaunch): void {
  launchEnded(carnet, launch.plan);
}

export function spawnLaunch(launch: CliLaunch, env: NodeJS.ProcessEnv): number {
  const result = spawnSync(launch.command, launch.args, {
    cwd: launch.cwd,
    stdio: 'inherit',
    env: { ...env, ...launch.env },
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}
