import { RucherError } from '@rucher/protocol';
import { rmSync } from 'node:fs';
import {
  type Carnet,
  openResolvedCarnet,
  openWorkspaceCarnet,
  type SessionKind,
} from '@rucher/core';
import { defineCommand } from 'citty';
import packageJson from '../package.json' with { type: 'json' };
import {
  postToolUse,
  preToolUse,
  stopHook,
  sessionEnd,
  sessionStart,
  subagentStart,
  subagentStop,
  userPromptSubmit,
} from './commands/hook.ts';
import { configCheck, configPath, configShow } from './commands/config.ts';
import { sessionDetach } from './commands/detach.ts';
import { findOnce } from './commands/find.ts';
import { kindsCheck, kindsList, kindsShow } from './commands/kinds.ts';
import { presetsCheck, presetsList, presetsShow } from './commands/presets.ts';
import { workflowsCheck, workflowsList, workflowsShow } from './commands/workflows.ts';
import { profilesCheck, profilesList, profilesShow } from './commands/profiles.ts';
import { logOnce } from './commands/log.ts';
import {
  hookDebugPath,
  hookDebugRows,
  readHookDebug,
  renderHookDebug,
  runHookCommand,
} from './hook-debug.ts';
import {
  abandonLaunch,
  finishLaunch,
  type AttachLaunch,
  type CliLaunch,
  planFork,
  planNew,
  liveAttach,
  newSessionInterface,
  planResume,
  positionals,
  runLaunch,
  spawnLaunch,
  splitPassthrough,
  startLaunch,
} from './commands/launch.ts';
import { openInterface } from './commands/desktop.ts';
import { pickSession } from './commands/picker.ts';
import { refAdd, refList, refRemove } from './commands/ref.ts';
import { reportOnce } from './commands/report.ts';
import {
  specDiff,
  specImport,
  specIndex,
  specRegen,
  specRemove,
  specSkill,
  type WithCarnet,
} from './commands/spec.ts';
import { runMcp } from './commands/mcp.ts';
import {
  serverChat,
  serverRun,
  serverStart,
  serverStatus,
  serverStop,
  versionInfo,
} from './commands/server.ts';
import { update } from './commands/update.ts';
import {
  sessionsClean,
  sessionsDemote,
  sessionsArchive,
  sessionsMerge,
  sessionsMove,
  sessionsOnce,
  sessionsPromote,
  sessionsRename,
} from './commands/sessions.ts';
import { statusOnce, statusWatch } from './commands/status.ts';
import { statusLine, statusLineDirectory } from './commands/statusline.ts';
import {
  workspaceAdd,
  workspaceCreate,
  workspaceDrop,
  workspaceEdit,
  workspaceErrors,
  workspaceErrorsAsync,
  workspaceMerge,
  workspaceList,
  workspacePath,
  workspaceRemove,
  workspaceRename,
  workspaceShow,
  workspaceSync,
} from './commands/ws.ts';
import { type Io, processIo, readStdin } from './io.ts';
import { terminalKeys } from './terminal-keys.ts';
import {
  chooseWorkspace,
  forwardWorkspace,
  namedWorkspace,
  openCliCarnet,
  workspaceArgument,
  workspaceNameArgument,
} from './workspace-option.ts';
import { CliError, findSession } from './session.ts';

function fail(io: Io, error: unknown): never {
  if (error instanceof CliError) {
    io.stderr(`error: ${error.message}${error.hint ? `\n  ${error.hint}` : ''}\n`);
  } else if (error instanceof RucherError) {
    io.stderr(`error: ${error.message}${error.hint ? `\n  ${error.hint}` : ''}\n`);
  } else {
    io.stderr(`error: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exit(1);
}

async function askWorkspace({ args }: { args: { ws?: string | undefined } }): Promise<void> {
  const io = processIo();
  try {
    await chooseWorkspace(io, args.ws);
  } catch (error) {
    fail(io, error);
  }
}

async function askNamedWorkspace({
  args,
}: {
  args: { name?: string | undefined; ws?: string | undefined };
}): Promise<void> {
  let workspace: string | undefined;
  try {
    workspace = namedWorkspace(args);
  } catch (error) {
    fail(processIo(), error);
  }
  await askWorkspace({ args: { ws: workspace } });
}

const kindArgument = {
  kind: { type: 'string', description: 'Agent kind, from rucher kinds list' },
} as const;

function agentKind(carnet: Carnet, value: string | undefined): string | undefined {
  const known = [...carnet.kinds().resolved.keys()];
  if (value === undefined || known.includes(value)) return value;
  throw new CliError(`Unknown agent kind ${value}`, `use one of ${known.join(', ')}`);
}

const colorArgument = {
  color: { type: 'boolean', default: true, description: 'Colored output (--no-color to disable)' },
} as const;

const sessionArgument = {
  session: {
    type: 'string',
    alias: 's',
    description: 'Session name, id or id prefix (default: most recently active)',
  },
} as const;

const statusCommand = defineCommand({
  meta: { name: 'status', description: 'Show agent statuses of a session' },
  args: {
    ...sessionArgument,
    all: { type: 'boolean', default: false, description: 'Every session with activity' },
    watch: { type: 'boolean', alias: 'w', default: false, description: 'Refresh continuously' },
    interval: {
      type: 'string',
      default: '1',
      description: 'Refresh interval in seconds with --watch',
    },
    ...kindArgument,
    ...workspaceArgument,
    ...colorArgument,
  },
  setup: askWorkspace,
  async run({ args }) {
    const io = processIo({ color: args.color });
    try {
      const carnet = openCliCarnet(io, args.ws);
      const options = { session: args.session, all: args.all, kind: agentKind(carnet, args.kind) };
      if (!args.watch) {
        statusOnce(carnet, io, options);
        return;
      }
      const controller = new AbortController();
      process.on('SIGINT', () => controller.abort());
      process.on('SIGTERM', () => controller.abort());
      const intervalMilliseconds = Math.max(Number(args.interval) || 1, 0.2) * 1000;
      await statusWatch(carnet, io, {
        ...options,
        intervalMilliseconds,
        signal: controller.signal,
        keys: terminalKeys(process.stdin, process.stdout),
        onResize: (listener) => {
          process.stdout.on('resize', listener);
          return () => process.stdout.off('resize', listener);
        },
      });
    } catch (error) {
      fail(io, error);
    }
  },
});

const logCommand = defineCommand({
  meta: { name: 'log', description: 'Show the last journal events of a session' },
  args: {
    ...sessionArgument,
    count: { type: 'string', alias: 'n', default: '20', description: 'Number of events' },
    md: { type: 'boolean', default: false, description: 'Markdown output, for archiving' },
    agents: {
      type: 'boolean',
      default: false,
      description: 'Agent events only, without session starts and ends',
    },
    ...kindArgument,
    ...workspaceArgument,
    ...colorArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo({ color: args.color });
    try {
      const carnet = openCliCarnet(io, args.ws);
      logOnce(carnet, io, {
        session: args.session,
        count: Number(args.count) || 20,
        md: args.md,
        agents: args.agents,
        kind: agentKind(carnet, args.kind),
      });
    } catch (error) {
      fail(io, error);
    }
  },
});

const findCommand = defineCommand({
  meta: {
    name: 'find',
    description: 'Find the sessions that talked about something, with where each one stands',
  },
  args: {
    question: { type: 'positional', description: 'What to look for', required: false },
    all: { type: 'boolean', default: false, description: 'Search every workspace' },
    limit: { type: 'string', default: '5', description: 'Number of sessions shown' },
    json: { type: 'boolean', default: false, description: 'JSON output' },
    reindex: {
      type: 'boolean',
      default: false,
      description: 'Rebuild the index of the workspace (every workspace with --all) first',
    },
    ...workspaceArgument,
    ...colorArgument,
  },
  async setup({ args }) {
    if (!args.all) await askWorkspace({ args });
  },
  run({ args }) {
    const io = processIo({ color: args.color });
    try {
      const carnet = args.all
        ? openResolvedCarnet({ cwd: io.cwd, env: io.env, workspace: args.ws }).carnet
        : openCliCarnet(io, args.ws);
      try {
        findOnce(carnet, io, {
          question: args.question,
          all: args.all,
          limit: Math.max(1, Number(args.limit) || 5),
          json: args.json,
          reindex: args.reindex,
        });
      } finally {
        carnet.close();
      }
    } catch (error) {
      fail(io, error);
    }
  },
});

const reportCommand = defineCommand({
  meta: {
    name: 'report',
    description:
      "Print an agent's report, a plan agent's plan with each answer beside its question",
  },
  args: {
    name: { type: 'positional', description: 'Agent name', required: true },
    ...sessionArgument,
    edit: { type: 'boolean', default: false, description: 'Open the report in $EDITOR' },
    path: { type: 'boolean', default: false, description: 'Print the report path alone' },
    'commit-message': {
      type: 'boolean',
      default: false,
      description: "The report's commit message, also a PR's title",
    },
    'pr-body': {
      type: 'boolean',
      default: false,
      description: 'A PR body: its Done, To test and Risks sections',
    },
    ...workspaceArgument,
    ...colorArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo({ color: args.color });
    let code = 0;
    withCarnet(io, args.ws, (carnet) => {
      code = reportOnce(carnet, io, args.name, {
        session: args.session,
        edit: args.edit,
        path: args.path,
        commitMessage: args['commit-message'],
        prBody: args['pr-body'],
      });
    });
    if (code !== 0) process.exit(code);
  },
});

const sessionsListCommand = defineCommand({
  meta: { name: 'list', description: 'List the named sessions of the workspace' },
  args: {
    all: { type: 'boolean', default: false, description: 'Include dormant and archived sessions' },
    ...workspaceArgument,
    ...colorArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo({ color: args.color });
    try {
      sessionsOnce(openCliCarnet(io, args.ws), io, { all: args.all });
    } catch (error) {
      fail(io, error);
    }
  },
});

const sessionsMergeCommand = defineCommand({
  meta: {
    name: 'merge',
    description: 'Move the agents, Main line and journal of one session into another, then drop it',
  },
  args: {
    from: {
      type: 'positional',
      description: 'Session to empty (name, id or id prefix)',
      required: true,
    },
    into: {
      type: 'positional',
      description: 'Session that keeps everything (name, id or id prefix)',
      required: true,
    },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    try {
      const carnet = openCliCarnet(io, args.ws);
      sessionsMerge(carnet, args.from, args.into, io);
      carnet.close();
    } catch (error) {
      fail(io, error);
    }
  },
});

const sessionReference = {
  type: 'positional',
  description: 'Session name, id or id prefix',
  required: true,
} as const;

const sessionsRenameCommand = defineCommand({
  meta: { name: 'rename', description: 'Rename a session that is not running' },
  args: {
    session: sessionReference,
    name: { type: 'positional', description: 'New name', required: true },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) => sessionsRename(carnet, args.session, args.name, io));
  },
});

const sessionsPromoteCommand = defineCommand({
  meta: { name: 'promote', description: 'Make a temp session active (a name is needed)' },
  args: {
    session: sessionReference,
    name: { type: 'positional', description: 'Name, when the session has none', required: false },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) => sessionsPromote(carnet, args.session, args.name, io));
  },
});

const sessionsDemoteCommand = defineCommand({
  meta: { name: 'demote', description: 'Make an active session temp, keeping its name' },
  args: { session: sessionReference, ...workspaceArgument },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) => sessionsDemote(carnet, args.session, io));
  },
});

const purgeArgument = {
  purge: { type: 'boolean', default: false, description: 'Also delete the harness transcript' },
} as const;

const sessionsArchiveCommand = defineCommand({
  meta: {
    name: 'archive',
    description: 'Archive an idle session: close its agents and clean its shipped branches',
  },
  args: { session: sessionReference, ...purgeArgument, ...workspaceArgument },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) =>
      sessionsArchive(carnet, args.session, io, { purge: args.purge }),
    );
  },
});

const sessionsMoveCommand = defineCommand({
  meta: {
    name: 'move',
    description: 'Move a session, its agents, Main line and journal to another workspace',
  },
  args: {
    session: sessionReference,
    to: { type: 'string', required: true, description: 'Target workspace name' },
    merge: {
      type: 'boolean',
      default: false,
      description: 'Merge into the session the target workspace already has under this id or name',
    },
    'dry-run': { type: 'boolean', default: false, description: 'Show what would move' },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) =>
      sessionsMove(carnet, args.session, args.to, io, {
        merge: args.merge,
        dryRun: args['dry-run'],
      }),
    );
  },
});

const sessionsCleanCommand = defineCommand({
  meta: {
    name: 'clean',
    description:
      'Archive sessions that reached the archive age; reset running ones whose process is gone; remove applied agent branches',
  },
  args: {
    ...purgeArgument,
    force: {
      type: 'boolean',
      default: false,
      description: 'Also remove agent branches and worktrees not committed or with changes',
    },
    'dry-run': {
      type: 'boolean',
      default: false,
      description: 'Show what would be archived or removed',
    },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) =>
      sessionsClean(carnet, io, {
        purge: args.purge,
        force: args.force,
        dryRun: args['dry-run'],
      }),
    );
  },
});

const sessionsCommand = defineCommand({
  meta: { name: 'sessions', description: 'List and manage the sessions of the workspace' },
  args: { ...workspaceArgument },
  setup: forwardWorkspace,
  default: 'list',
  subCommands: {
    list: sessionsListCommand,
    merge: sessionsMergeCommand,
    move: sessionsMoveCommand,
    rename: sessionsRenameCommand,
    promote: sessionsPromoteCommand,
    demote: sessionsDemoteCommand,
    archive: sessionsArchiveCommand,
    clean: sessionsCleanCommand,
  },
});

function withCarnet(io: Io, workspace: string | undefined, run: (carnet: Carnet) => void): void {
  try {
    const carnet = openCliCarnet(io, workspace);
    try {
      run(carnet);
    } finally {
      carnet.close();
    }
  } catch (error) {
    fail(io, error);
  }
}

const refAddCommand = defineCommand({
  meta: { name: 'add', description: 'Attach markdown documents to the session, or to one agent' },
  args: {
    paths: { type: 'positional', description: 'Markdown files', required: true },
    agent: { type: 'string', description: 'An open agent: only its brief gets the documents' },
    ...sessionArgument,
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) =>
      refAdd(carnet, io, args._, { session: args.session, agent: args.agent }),
    );
  },
});

const refListCommand = defineCommand({
  meta: { name: 'list', description: 'Reference documents of the session: title, path, size' },
  args: {
    agent: { type: 'string', description: 'Also the documents of this agent' },
    all: { type: 'boolean', default: false, description: 'Include removed documents' },
    ...sessionArgument,
    ...workspaceArgument,
    ...colorArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo({ color: args.color });
    withCarnet(io, args.ws, (carnet) =>
      refList(carnet, io, { session: args.session, agent: args.agent, all: args.all }),
    );
  },
});

const refRemoveCommand = defineCommand({
  meta: { name: 'remove', description: 'Detach a reference document, by number or path' },
  args: {
    ref: { type: 'positional', description: 'Reference number or path', required: true },
    ...sessionArgument,
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) => refRemove(carnet, io, args.ref, { session: args.session }));
  },
});

const refCommand = defineCommand({
  meta: {
    name: 'ref',
    description: 'Reference documents (specs, tickets) agents read by path, never copied',
  },
  args: { ...workspaceArgument },
  setup: forwardWorkspace,
  default: 'list',
  subCommands: { list: refListCommand, add: refAddCommand, remove: refRemoveCommand },
});

function runSpec(io: Io, run: () => number | void): void {
  try {
    process.exitCode = run() ?? 0;
  } catch (error) {
    fail(io, error);
  }
}

const specWorkspace =
  (io: Io, workspace: string | undefined): WithCarnet =>
  (run) => {
    const carnet = openCliCarnet(io, workspace);
    try {
      run(carnet);
    } finally {
      carnet.close();
    }
  };

const specIndexOption = {
  index: { type: 'string', description: 'Index file name, when not rucher-index.yaml' },
} as const;

const specAgentOption = {
  agent: { type: 'string', description: 'An open agent: the folder is its own' },
} as const;

const specImportCommand = defineCommand({
  meta: {
    name: 'import',
    description: 'Attach a spec folder; without an index, print the request that writes one',
  },
  args: {
    folder: { type: 'positional', description: 'Spec folder', required: true },
    ...specIndexOption,
    ...specAgentOption,
    ...sessionArgument,
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    runSpec(io, () => specImport(io, specWorkspace(io, args.ws), args.folder, args));
  },
});

const specRemoveCommand = defineCommand({
  meta: { name: 'remove', description: 'Detach a spec folder' },
  args: {
    folder: { type: 'positional', description: 'Spec folder', required: true },
    ...specIndexOption,
    ...specAgentOption,
    ...sessionArgument,
    ...workspaceArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo();
    withCarnet(io, args.ws, (carnet) => specRemove(carnet, io, args.folder, args));
  },
});

const specIndexCommand = defineCommand({
  meta: {
    name: 'index',
    description: 'Check the index of a folder, or of each attached one, against its files',
  },
  args: {
    folder: { type: 'positional', description: 'Spec folder', required: false },
    ...specIndexOption,
    agent: { type: 'string', description: 'Also the folders of this agent' },
    ...sessionArgument,
    ...workspaceArgument,
    ...colorArgument,
  },
  async setup({ args }) {
    // A folder given by path needs no workspace.
    if (!args.folder) await askWorkspace({ args });
  },
  run({ args }) {
    const io = processIo({ color: args.color });
    runSpec(io, () => specIndex(io, specWorkspace(io, args.ws), args.folder, args));
  },
});

const specDiffCommand = defineCommand({
  meta: { name: 'diff', description: 'What changed in the attached spec folders' },
  args: {
    since: {
      type: 'string',
      description: 'A revision of the index, or a date (default: the last change seen)',
    },
    agent: { type: 'string', description: 'Also the folders of this agent' },
    ...sessionArgument,
    ...workspaceArgument,
    ...colorArgument,
  },
  setup: askWorkspace,
  run({ args }) {
    const io = processIo({ color: args.color });
    withCarnet(io, args.ws, (carnet) => {
      process.exitCode = specDiff(carnet, io, args);
    });
  },
});

const specRegenCommand = defineCommand({
  meta: {
    name: 'regen',
    description: 'Print the request that redoes entries of an index, by default those that need it',
  },
  args: {
    ids: { type: 'positional', description: 'Entry ids', required: false },
    folder: { type: 'string', description: 'Spec folder, when not the only one attached' },
    ...specIndexOption,
    agent: { type: 'string', description: 'Also the folders of this agent' },
    ...sessionArgument,
    ...workspaceArgument,
  },
  async setup({ args }) {
    if (!args.folder) await askWorkspace({ args });
  },
  run({ args }) {
    const io = processIo();
    runSpec(io, () => specRegen(io, specWorkspace(io, args.ws), args._, args));
  },
});

const specSkillCommand = defineCommand({
  meta: {
    name: 'skill',
    description: 'The skill that writes a spec and its index, for Claude web or Desktop',
  },
  args: {
    folder: {
      type: 'positional',
      description: 'Where to write rucher-spec/SKILL.md (default: printed)',
      required: false,
    },
  },
  run({ args }) {
    const io = processIo();
    runSpec(io, () => specSkill(io, args.folder));
  },
});

const specCommand = defineCommand({
  meta: { name: 'spec', description: 'Indexed specs: attach, check, compare, and write them' },
  args: { ...workspaceArgument },
  setup: forwardWorkspace,
  subCommands: {
    import: specImportCommand,
    remove: specRemoveCommand,
    index: specIndexCommand,
    diff: specDiffCommand,
    regen: specRegenCommand,
    skill: specSkillCommand,
  },
});

async function launch(
  io: Io,
  workspace: string | undefined,
  plan: (carnet: Carnet) => CliLaunch | AttachLaunch | Promise<CliLaunch | AttachLaunch>,
): Promise<void> {
  let carnet: Carnet | undefined;
  const close = (): void => {
    carnet?.close();
    carnet = undefined;
  };
  try {
    carnet = openCliCarnet(io, workspace);
    const { workspace: opened } = carnet;
    const launchPlan = await plan(carnet);
    if ('attach' in launchPlan) {
      close();
      process.exitCode = spawnLaunch(launchPlan, io.env);
      return;
    }
    let pid: number | undefined;
    let exitCode: number;
    try {
      exitCode = await runLaunch(launchPlan, io.env, (started) => {
        pid = started;
        try {
          startLaunch(carnet!, launchPlan, started);
        } finally {
          close();
        }
      });
    } catch (error) {
      if (pid === undefined && carnet) abandonLaunch(carnet, launchPlan);
      throw error;
    }
    // The same workspace as at launch, whatever the session's process did to the cwd.
    const after = openWorkspaceCarnet(opened, { env: io.env });
    finishLaunch(after, launchPlan, pid);
    after.close();
    process.exitCode = exitCode;
  } catch (error) {
    fail(io, error);
  } finally {
    close();
  }
}

const passthroughHelp = 'Arguments after -- are passed to Claude Code';

// The workspace option takes a value, which would otherwise read as a positional.
export function withoutWorkspaceOption(own: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < own.length; index += 1) {
    const argument = own[index] ?? '';
    if (argument === '--ws') index += 1;
    else if (!argument.startsWith('--ws=')) kept.push(argument);
  }
  return kept;
}

const interfaceArgument = {
  interface: {
    type: 'string',
    description: 'claude-code, or rucher to run the session in the Rucher server (preview)',
  },
} as const;

function withoutInterfaceOption(own: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < own.length; index += 1) {
    const argument = own[index] ?? '';
    if (argument === '--interface') index += 1;
    else if (!argument.startsWith('--interface=')) kept.push(argument);
  }
  return kept;
}

async function newSession(
  io: Io,
  args: { ws?: string | undefined; interface?: string | undefined },
  rawArgs: readonly string[],
  kind: SessionKind,
): Promise<void> {
  const { own, passthrough } = splitPassthrough(rawArgs);
  const name = positionals(withoutInterfaceOption(withoutWorkspaceOption(own)))[0];
  let workspace: string;
  try {
    const carnet = openCliCarnet(io, args.ws);
    const iface = newSessionInterface(carnet, io, args.interface);
    workspace = carnet.requireWorkspace().name;
    carnet.close();
    if (iface === 'rucher') {
      if (passthrough.length > 0) {
        throw new CliError('Arguments after -- go to Claude Code, not to the Rucher server');
      }
      process.exitCode = await openInterface(io, {
        create: { workspace, name, temp: kind === 'temp' },
      });
      return;
    }
  } catch (error) {
    fail(io, error);
  }
  await launch(io, args.ws, (carnet) => planNew(carnet, io, { kind, name, passthrough }));
}

const newCommand = defineCommand({
  meta: { name: 'new', description: `Start a named, durable session. ${passthroughHelp}` },
  args: {
    name: { type: 'positional', description: 'Session name', required: true },
    ...interfaceArgument,
    ...workspaceArgument,
  },
  setup: askWorkspace,
  async run({ args, rawArgs }) {
    await newSession(processIo(), args, rawArgs, 'active');
  },
});

const tmpCommand = defineCommand({
  meta: { name: 'tmp', description: `Start a temporary session. ${passthroughHelp}` },
  args: {
    name: { type: 'positional', description: 'Optional session name', required: false },
    ...interfaceArgument,
    ...workspaceArgument,
  },
  setup: askWorkspace,
  async run({ args, rawArgs }) {
    await newSession(processIo(), args, rawArgs, 'temp');
  },
});

const resumeCommand = defineCommand({
  meta: {
    name: 'resume',
    description: `Resume a session in its harness, or pick one when none is given. ${passthroughHelp}`,
  },
  args: {
    session: {
      type: 'positional',
      description: 'Session name, id or id prefix',
      required: false,
    },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  async run({ args, rawArgs }) {
    const { own, passthrough } = splitPassthrough(rawArgs);
    const io = processIo();
    let reference: string;
    try {
      const carnet = openCliCarnet(io, args.ws);
      const session = findSession(
        carnet,
        positionals(withoutWorkspaceOption(own))[0] ?? (await pickSession(carnet)).id,
      );
      carnet.close();
      reference = session.id;
      // A server session reopens in the server, never in a terminal harness.
      if (session.interface === 'rucher') {
        process.exitCode = await openInterface(io, { session: session.id });
        return;
      }
    } catch (error) {
      fail(io, error);
    }
    await launch(
      io,
      args.ws,
      (carnet) =>
        liveAttach(carnet, io, reference) ?? planResume(carnet, io, reference, passthrough),
    );
  },
});

const detachCommand = defineCommand({
  meta: {
    name: 'detach',
    description: 'Let a session go, so that a terminal or the app can resume it',
  },
  args: {
    session: {
      type: 'positional',
      description: 'Session name, id or id prefix',
      required: true,
    },
    yes: {
      type: 'boolean',
      default: false,
      description: 'Interrupt what runs without asking',
    },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  async run({ args }) {
    const io = processIo();
    try {
      const carnet = openCliCarnet(io, args.ws);
      await sessionDetach(carnet, io, args.session, {
        yes: args.yes,
        confirm: process.stdin.isTTY
          ? (question) => askNo(`${question} Detach? [y/N] `)
          : undefined,
      });
      carnet.close();
    } catch (error) {
      fail(io, error);
    }
  },
});

const forkCommand = defineCommand({
  meta: {
    name: 'fork',
    description: `Branch a session into a new one, temporary unless --active. ${passthroughHelp}`,
  },
  args: {
    session: { type: 'positional', description: 'Session to branch from', required: true },
    name: { type: 'positional', description: 'Name of the new session', required: false },
    active: {
      type: 'boolean',
      default: false,
      description: 'Make the new session durable (needs a name)',
    },
    ...workspaceArgument,
  },
  setup: askWorkspace,
  async run({ args, rawArgs }) {
    const { own, passthrough } = splitPassthrough(rawArgs);
    const [reference, name] = positionals(withoutWorkspaceOption(own));
    const io = processIo();
    await launch(io, args.ws, (carnet) =>
      planFork(carnet, io, reference ?? '', {
        name,
        active: own.includes('--active'),
        passthrough,
      }),
    );
  },
});

async function askYes(question: string): Promise<boolean> {
  const { createInterface } = await import('node:readline/promises');
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return !/^n/i.test((await prompt.question(question)).trim());
  } finally {
    prompt.close();
  }
}

async function askNo(question: string): Promise<boolean> {
  const { createInterface } = await import('node:readline/promises');
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y/i.test((await prompt.question(question)).trim());
  } finally {
    prompt.close();
  }
}

function commaList(value: string | undefined): string[] | undefined {
  return value
    ?.split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const wsCommand = defineCommand({
  meta: {
    name: 'ws',
    description:
      'The workspaces: create, rename, merge, list, show, add or remove repos, render, edit instructions',
  },
  args: { ...workspaceArgument },
  setup: forwardWorkspace,
  default: 'list',
  subCommands: {
    list: defineCommand({
      meta: { name: 'list', description: 'Workspaces with their repo and session counts' },
      args: { ...colorArgument },
      run({ args }) {
        process.exitCode = workspaceList(processIo({ color: args.color }));
      },
    }),
    create: defineCommand({
      meta: { name: 'create', description: 'Create a workspace and render its run directory' },
      args: {
        name: { type: 'positional', description: 'Workspace name: a-z, 0-9 and -', required: true },
        repos: { type: 'string', description: 'Comma-separated repo paths' },
        ...colorArgument,
      },
      run({ args }) {
        const io = processIo({ color: args.color });
        process.exitCode = workspaceErrors(io, () =>
          workspaceCreate(args.name, io, { repos: commaList(args.repos) }),
        );
      },
    }),
    rename: defineCommand({
      meta: {
        name: 'rename',
        description:
          'Rename a workspace: its definition, run directory, Claude Code project folder and rows',
      },
      args: {
        old: { type: 'positional', description: 'Current workspace name', required: true },
        new: { type: 'positional', description: 'New name: a-z, 0-9 and -', required: true },
        'dry-run': {
          type: 'boolean',
          default: false,
          description: 'Print what would move, change nothing',
        },
      },
      run({ args }) {
        const io = processIo();
        process.exitCode = workspaceErrors(io, () =>
          workspaceRename(args.old, args.new, io, { dryRun: args['dry-run'] }),
        );
      },
    }),
    merge: defineCommand({
      meta: {
        name: 'merge',
        description:
          'Merge a workspace into another: sessions, reports, Claude Code conversations, instructions',
      },
      args: {
        from: { type: 'positional', description: 'Workspace merged, then removed', required: true },
        into: { type: 'positional', description: 'Workspace kept', required: true },
        'dry-run': {
          type: 'boolean',
          default: false,
          description: 'Print what would move, change nothing',
        },
        edit: {
          type: 'boolean',
          default: true,
          description: 'Open the merged instructions in $EDITOR (--no-edit to skip)',
        },
        yes: { type: 'boolean', default: false, description: 'Merge without asking' },
      },
      async run({ args }) {
        const io = processIo();
        process.exitCode = await workspaceErrorsAsync(io, () =>
          workspaceMerge(args.from, args.into, io, {
            dryRun: args['dry-run'],
            edit: args.edit,
            yes: args.yes,
            confirm: process.stdin.isTTY ? askNo : undefined,
          }),
        );
      },
    }),
    drop: defineCommand({
      meta: {
        name: 'drop',
        description:
          'Archive the sessions of a workspace and remove its definition, keeping its run directory',
      },
      args: {
        name: { type: 'positional', description: 'Workspace name', required: true },
        purge: {
          type: 'boolean',
          default: false,
          description: 'Also delete its run directory',
        },
      },
      run({ args }) {
        const io = processIo();
        process.exitCode = workspaceErrors(io, () =>
          workspaceDrop(args.name, io, { purge: args.purge }),
        );
      },
    }),
    show: defineCommand({
      meta: {
        name: 'show',
        description:
          'Name, definition, run directory, repos and instruction files of the workspace',
      },
      args: { ...workspaceNameArgument, ...workspaceArgument, ...colorArgument },
      setup: askNamedWorkspace,
      run({ args }) {
        process.exitCode = workspaceShow(processIo({ color: args.color }), {
          workspace: namedWorkspace(args),
        });
      },
    }),
    add: defineCommand({
      meta: {
        name: 'add',
        description: 'Add a repo path to the workspace, then render its run directory',
      },
      args: {
        path: { type: 'positional', description: 'Repo path', required: true },
        ...workspaceArgument,
        ...colorArgument,
      },
      setup: askWorkspace,
      run({ args }) {
        process.exitCode = workspaceAdd(args.path, processIo({ color: args.color }), {
          workspace: args.ws,
        });
      },
    }),
    remove: defineCommand({
      meta: {
        name: 'remove',
        description: 'Remove a repo from the workspace, then render its run directory',
      },
      args: {
        path: { type: 'positional', description: 'Repo path or name', required: true },
        ...workspaceArgument,
        ...colorArgument,
      },
      setup: askWorkspace,
      run({ args }) {
        process.exitCode = workspaceRemove(args.path, processIo({ color: args.color }), {
          workspace: args.ws,
        });
      },
    }),
    sync: defineCommand({
      meta: {
        name: 'sync',
        description:
          "Render the workspace's run directory (instruction copies, generated settings)",
      },
      args: { ...workspaceNameArgument, ...workspaceArgument, ...colorArgument },
      setup: askNamedWorkspace,
      run({ args }) {
        process.exitCode = workspaceSync(processIo({ color: args.color }), {
          workspace: namedWorkspace(args),
        });
      },
    }),
    edit: defineCommand({
      meta: {
        name: 'edit',
        description:
          "Open the instructions (a repo's with --repo, workspace.json with --json) in $EDITOR, then sync",
      },
      args: {
        ...workspaceNameArgument,
        json: { type: 'boolean', default: false, description: 'Edit workspace.json instead' },
        repo: {
          type: 'string',
          description: 'Edit your own instructions for this repo of the workspace instead',
        },
        ...workspaceArgument,
      },
      setup: askNamedWorkspace,
      async run({ args }) {
        process.exitCode = await workspaceEdit(processIo(), {
          workspace: namedWorkspace(args),
          json: args.json,
          repo: args.repo,
          confirm: askYes,
        });
      },
    }),
    path: defineCommand({
      meta: {
        name: 'path',
        description: 'Print the run directory path (or the definition with --def), for cd "$(...)"',
      },
      args: {
        def: { type: 'boolean', default: false, description: 'The definition folder instead' },
        ...workspaceNameArgument,
        run: { type: 'boolean', default: false, description: 'The run directory (default)' },
        ...workspaceArgument,
      },
      setup: askNamedWorkspace,
      run({ args }) {
        process.exitCode = workspacePath(processIo(), {
          workspace: namedWorkspace(args),
          definition: args.def,
        });
      },
    }),
  },
});

const configCommand = defineCommand({
  meta: {
    name: 'config',
    description:
      'The run configuration: global file path, resolved values and their sources, checks',
  },
  default: 'show',
  subCommands: {
    path: defineCommand({
      meta: { name: 'path', description: 'Print the path of the global config file' },
      run() {
        process.exitCode = configPath(processIo());
      },
    }),
    show: defineCommand({
      meta: {
        name: 'show',
        description: 'Resolved config of the workspace, and the harness and model of each kind',
      },
      args: {
        ...workspaceArgument,
        ...kindArgument,
        sources: {
          type: 'boolean',
          default: false,
          description: 'Show the level and source that set each key',
        },
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = configShow(processIo({ color: args.color }), {
          workspace: args.ws,
          kind: args.kind,
          sources: args.sources,
          json: args.json,
        });
      },
    }),
    check: defineCommand({
      meta: {
        name: 'check',
        description: 'Check the global config and every workspace config (or the one given)',
      },
      args: { ...workspaceArgument },
      run({ args }) {
        process.exitCode = configCheck(processIo(), { workspace: args.ws });
      },
    }),
  },
});

const kindsCommand = defineCommand({
  meta: {
    name: 'kinds',
    description: "Agent kinds: built-in, yours and the workspace's, resolved and checked",
  },
  default: 'list',
  subCommands: {
    list: defineCommand({
      meta: { name: 'list', description: 'Kinds of the workspace, with their layer and tag' },
      args: {
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = kindsList(processIo({ color: args.color }), {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    show: defineCommand({
      meta: {
        name: 'show',
        description:
          'Resolved fields of a kind, the definition that set each one, and its contract',
      },
      args: {
        name: { type: 'positional', required: true, description: 'Kind name' },
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = kindsShow(processIo({ color: args.color }), args.name, {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    check: defineCommand({
      meta: {
        name: 'check',
        description: "Check your kinds and every workspace's (or the one given)",
      },
      args: { ...workspaceArgument },
      run({ args }) {
        process.exitCode = kindsCheck(processIo(), { workspace: args.ws });
      },
    }),
  },
});

const presetsCommand = defineCommand({
  meta: {
    name: 'presets',
    description: "Presets: built-in, yours and the workspace's, resolved and checked",
  },
  default: 'list',
  subCommands: {
    list: defineCommand({
      meta: { name: 'list', description: 'Presets of the workspace, with their layer and kind' },
      args: {
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = presetsList(processIo({ color: args.color }), {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    show: defineCommand({
      meta: {
        name: 'show',
        description: 'Resolved values of a preset, the definition that set each one, and its text',
      },
      args: {
        name: { type: 'positional', required: true, description: 'Preset name' },
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = presetsShow(processIo({ color: args.color }), args.name, {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    check: defineCommand({
      meta: {
        name: 'check',
        description: "Check your presets and every workspace's (or the one given)",
      },
      args: { ...workspaceArgument },
      run({ args }) {
        process.exitCode = presetsCheck(processIo(), { workspace: args.ws });
      },
    }),
  },
});

const workflowsCommand = defineCommand({
  meta: {
    name: 'workflows',
    description: "Workflows: built-in, yours and the workspace's, resolved and checked",
  },
  default: 'list',
  subCommands: {
    list: defineCommand({
      meta: { name: 'list', description: 'Workflows of the workspace, with their layer and steps' },
      args: {
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = workflowsList(processIo({ color: args.color }), {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    show: defineCommand({
      meta: {
        name: 'show',
        description: 'Resolved steps of a workflow and the transition of each',
      },
      args: {
        name: { type: 'positional', required: true, description: 'Workflow name' },
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = workflowsShow(processIo({ color: args.color }), args.name, {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    check: defineCommand({
      meta: {
        name: 'check',
        description: "Check your workflows and every workspace's (or the one given)",
      },
      args: { ...workspaceArgument },
      run({ args }) {
        process.exitCode = workflowsCheck(processIo(), { workspace: args.ws });
      },
    }),
  },
});

const profilesCommand = defineCommand({
  meta: {
    name: 'profiles',
    description: "Autonomy profiles: built-in, yours and the workspace's, resolved and checked",
  },
  default: 'list',
  subCommands: {
    list: defineCommand({
      meta: { name: 'list', description: 'Profiles of the workspace, with their layer and notes' },
      args: {
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = profilesList(processIo({ color: args.color }), {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    show: defineCommand({
      meta: {
        name: 'show',
        description: 'Resolved keys of a profile, the definition that set each one, and its notes',
      },
      args: {
        name: { type: 'positional', required: true, description: 'Profile name' },
        ...workspaceArgument,
        json: { type: 'boolean', default: false, description: 'Print JSON' },
        ...colorArgument,
      },
      run({ args }) {
        process.exitCode = profilesShow(processIo({ color: args.color }), args.name, {
          workspace: args.ws,
          json: args.json,
        });
      },
    }),
    check: defineCommand({
      meta: {
        name: 'check',
        description: "Check your profiles and every workspace's (or the one given)",
      },
      args: { ...workspaceArgument },
      run({ args }) {
        process.exitCode = profilesCheck(processIo(), { workspace: args.ws });
      },
    }),
  },
});

const hookCommand = defineCommand({
  meta: {
    name: 'hook',
    description: 'Harness hook entry points (Claude Code, JSON payload on stdin)',
  },
  subCommands: {
    'session-start': defineCommand({
      meta: { name: 'session-start', description: 'SessionStart hook: records the session' },
      async run() {
        process.exitCode = runHookCommand(
          'session-start',
          sessionStart,
          await readStdin(),
          processIo(),
        );
      },
    }),
    'session-end': defineCommand({
      meta: { name: 'session-end', description: 'SessionEnd hook: marks the session idle' },
      async run() {
        process.exitCode = runHookCommand(
          'session-end',
          sessionEnd,
          await readStdin(),
          processIo(),
        );
      },
    }),
    'pre-tool-use': defineCommand({
      meta: {
        name: 'pre-tool-use',
        description: 'PreToolUse hook: marks the main turn as waiting on the human',
      },
      async run() {
        process.exitCode = runHookCommand(
          'pre-tool-use',
          preToolUse,
          await readStdin(),
          processIo(),
        );
      },
    }),
    stop: defineCommand({
      meta: { name: 'stop', description: "Stop hook: ends the main agent's turn" },
      async run() {
        process.exitCode = runHookCommand('stop', stopHook, await readStdin(), processIo());
      },
    }),
    'post-tool-use': defineCommand({
      meta: {
        name: 'post-tool-use',
        description: 'PostToolUse hook: marks the main turn working',
      },
      async run() {
        process.exitCode = runHookCommand(
          'post-tool-use',
          postToolUse,
          await readStdin(),
          processIo(),
        );
      },
    }),
    'user-prompt-submit': defineCommand({
      meta: {
        name: 'user-prompt-submit',
        description:
          'UserPromptSubmit hook: starts the main turn, names the session after a /rename',
      },
      async run() {
        process.exitCode = runHookCommand(
          'user-prompt-submit',
          userPromptSubmit,
          await readStdin(),
          processIo(),
        );
      },
    }),
    'subagent-start': defineCommand({
      meta: {
        name: 'subagent-start',
        description: 'SubagentStart hook: pairs the fork with its agent',
      },
      async run() {
        process.exitCode = runHookCommand(
          'subagent-start',
          subagentStart,
          await readStdin(),
          processIo(),
        );
      },
    }),
    debug: defineCommand({
      meta: {
        name: 'debug',
        description:
          'What the hooks injected while RUCHER_HOOK_DEBUG=1: calls, bytes and estimated tokens per hook',
      },
      args: {
        session: { type: 'string', description: 'Only this session (id or id prefix)' },
        clear: { type: 'boolean', description: 'Empty the debug log' },
      },
      run({ args }) {
        const io = processIo();
        if (args.clear) {
          rmSync(hookDebugPath(io.env), { force: true });
          return;
        }
        io.stdout(renderHookDebug(hookDebugRows(readHookDebug(io.env, args.session))));
        io.stdout(`log: ${hookDebugPath(io.env)}\n`);
      },
    }),
    'subagent-stop': defineCommand({
      meta: {
        name: 'subagent-stop',
        description: 'SubagentStop hook: flags a fork that never called agent_done',
      },
      async run() {
        process.exitCode = runHookCommand(
          'subagent-stop',
          subagentStop,
          await readStdin(),
          processIo(),
        );
      },
    }),
  },
});

const statusLineCommand = defineCommand({
  meta: {
    name: 'statusline',
    description:
      "Print the session's one-line status for a Claude Code statusLine command (JSON on stdin)",
  },
  args: {
    dir: {
      type: 'boolean',
      description: 'Print the folder of the status line files instead (for the plugin mod)',
    },
  },
  async run({ args }) {
    if (args.dir) {
      process.exitCode = statusLineDirectory(processIo());
      return;
    }
    process.exitCode = statusLine(await readStdin(), processIo());
  },
});

function serverAction(run: (io: Io) => Promise<number>): () => Promise<void> {
  return async () => {
    const io = processIo();
    try {
      process.exitCode = await run(io);
    } catch (error) {
      fail(io, error);
    }
  };
}

const serverCommand = defineCommand({
  meta: {
    name: 'server',
    description: 'The Rucher server (preview): runs server sessions, serves their clients',
  },
  subCommands: {
    start: defineCommand({
      meta: { name: 'start', description: 'Start the server in the background, unless it runs' },
      args: { json: { type: 'boolean', description: 'Print JSON' } },
      run: ({ args }) => serverAction((io) => serverStart(io, args.json === true))(),
    }),
    stop: defineCommand({
      meta: { name: 'stop', description: 'Stop the server; --force also closes its sessions' },
      args: { force: { type: 'boolean', description: 'Close open sessions' } },
      run: ({ args }) => serverAction((io) => serverStop(io, args.force === true))(),
    }),
    status: defineCommand({
      meta: {
        name: 'status',
        description: 'Whether the server runs, its pid, socket, MCP address and sessions',
      },
      args: { json: { type: 'boolean', description: 'Print JSON' } },
      run: ({ args }) => serverAction((io) => serverStatus(io, args.json === true))(),
    }),
    chat: defineCommand({
      meta: {
        name: 'chat',
        description: 'Talk to the main of a server session in the terminal (preview)',
      },
      args: { session: { type: 'positional', description: 'Session name or id', required: true } },
      run: ({ args }) => serverAction((io) => serverChat(io, { session: args.session }))(),
    }),
    run: defineCommand({
      meta: {
        name: 'run',
        description: 'Run the server in the foreground (what start spawns)',
        hidden: true,
      },
      run: serverAction((io) => serverRun(io)),
    }),
  },
});

const versionCommand = defineCommand({
  meta: {
    name: 'version',
    description: 'The CLI version, its protocol and the app version that goes with it',
  },
  args: { json: { type: 'boolean', description: 'Print JSON' } },
  run({ args }) {
    process.exitCode = versionInfo(processIo(), args.json === true);
  },
});

const updateCommand = defineCommand({
  meta: {
    name: 'update',
    description: 'Update the CLI and the desktop app together, with one password at most',
  },
  args: {
    check: { type: 'boolean', description: 'Say what would change, and change nothing' },
    json: {
      type: 'boolean',
      description: 'One JSON event per line; the password is asked by a window',
    },
    yes: { type: 'boolean', description: 'Do not ask before stopping agents at work' },
  },
  async run({ args }) {
    process.exitCode = await update(processIo(), {
      check: args.check === true,
      json: args.json === true,
      yes: args.yes === true,
    });
  },
});

const mcpCommand = defineCommand({
  meta: { name: 'mcp', description: 'Run the Rucher MCP server over stdio' },
  run() {
    runMcp(processIo());
  },
});

export const main = defineCommand({
  meta: {
    name: 'rucher',
    version: packageJson.version,
    description: 'Status, journal and sessions of your coding agents (Claude Code today)',
  },
  subCommands: {
    status: statusCommand,
    log: logCommand,
    find: findCommand,
    report: reportCommand,
    new: newCommand,
    tmp: tmpCommand,
    resume: resumeCommand,
    detach: detachCommand,
    fork: forkCommand,
    sessions: sessionsCommand,
    ref: refCommand,
    spec: specCommand,
    ws: wsCommand,
    config: configCommand,
    profiles: profilesCommand,
    kinds: kindsCommand,
    presets: presetsCommand,
    workflows: workflowsCommand,
    hook: hookCommand,
    statusline: statusLineCommand,
    server: serverCommand,
    version: versionCommand,
    update: updateCommand,
    mcp: mcpCommand,
  },
});
