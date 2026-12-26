import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Complete } from '@bomb.sh/tab';
import tab from '@bomb.sh/tab/citty';
import { definitions, listWorkspaces, openCarnet, resolveWorkspace, shortId } from '@rucher/core';
import type { CommandDef } from 'citty';

type Handler = (complete: Complete) => void;

export interface CompletionContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
  typedWords: string[];
}

const hiddenCommands = new Set(['hook', 'mcp']);

// Suggestions are printed on the shell line: any error must stay silent.
function quietly(suggest: () => void): void {
  try {
    suggest();
  } catch {}
}

// tab's parser takes `--ws=shop` for a flag expecting its value in the next word, so it never
// reaches the positional. The word under the cursor stays whole: tab completes `--ws=sh` itself.
export function splitInlineValues(words: string[]): string[] {
  return words.flatMap((word, index) => {
    const inline = index < words.length - 1 ? /^(--?[\w-]+)=(.*)$/.exec(word) : null;
    return inline ? [inline[1] as string, inline[2] as string] : [word];
  });
}

// The word under the cursor is left out: it is being completed, not chosen yet.
function readTypedWords({ typedWords }: CompletionContext) {
  const typed = typedWords.slice(0, -1);
  const passthrough = typed.indexOf('--');
  const own = passthrough === -1 ? typed : typed.slice(0, passthrough);
  const flag = own.lastIndexOf('--ws');
  const workspace = flag === -1 ? undefined : own[flag + 1];
  const words = own.filter((_, index) => !(index > 0 && own[index - 1] === '--ws'));
  return { workspace, words };
}

function inWorkspace(context: CompletionContext) {
  return { cwd: context.cwd, env: context.env, workspace: readTypedWords(context).workspace };
}

export function suggestSessions(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const carnet = openCarnet(inWorkspace(context));
    try {
      const typed = readTypedWords(context).words;
      const sessions = carnet.sessions.list({ includeTemp: true });
      const suggestions = [
        ...sessions.flatMap((session) =>
          session.name
            ? [{ value: session.name, description: session.purpose ?? session.status }]
            : [],
        ),
        ...sessions.flatMap((session) =>
          session.name ? [] : [{ value: shortId(session.id), description: session.status }],
        ),
      ];
      for (const suggestion of suggestions) {
        if (!typed.includes(suggestion.value)) {
          complete(suggestion.value, suggestion.description);
        }
      }
    } finally {
      carnet.close();
    }
  });
}

export function suggestWorkspaces(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    for (const workspace of listWorkspaces(context.env))
      complete(workspace.name, workspace.runDirectory);
  });
}

export function suggestRepos(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    for (const repo of resolveWorkspace(inWorkspace(context)).workspace?.repos ?? []) {
      complete(repo.path, repo.name);
    }
  });
}

export function suggestRepoNames(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const { workspace } = resolveWorkspace(inWorkspace(context));
    for (const repo of workspace?.repos ?? []) complete(repo.name, '');
  });
}

export function suggestProfiles(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const { workspace } = resolveWorkspace(inWorkspace(context));
    for (const definition of definitions(context.env, workspace).profiles().top.values()) {
      complete(definition.name, definition.layer);
    }
  });
}

export function suggestKinds(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const { workspace } = resolveWorkspace(inWorkspace(context));
    for (const definition of definitions(context.env, workspace).kinds().top.values()) {
      complete(definition.name, definition.layer);
    }
  });
}

export function suggestWorkflows(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const { workspace } = resolveWorkspace(inWorkspace(context));
    for (const definition of definitions(context.env, workspace).workflows().top.values()) {
      complete(definition.name, definition.layer);
    }
  });
}

export function suggestPresets(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const { workspace } = resolveWorkspace(inWorkspace(context));
    for (const definition of definitions(context.env, workspace).presets().top.values()) {
      complete(definition.name, definition.layer);
    }
  });
}

export function suggestAgentKinds(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const { workspace } = resolveWorkspace(inWorkspace(context));
    for (const kind of definitions(context.env, workspace).kinds().resolved.values()) {
      complete(kind.name, kind.layer);
    }
  });
}

export function suggestAgents(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const carnet = openCarnet(inWorkspace(context));
    try {
      const seen = new Set<string>();
      for (const session of carnet.sessions.list({ includeTemp: true })) {
        const label = session.name ?? shortId(session.id);
        for (const agent of carnet.agents.list(session.id, { includeClosed: true })) {
          if (seen.has(agent.name)) continue;
          seen.add(agent.name);
          complete(agent.name, agent.task ? `${agent.task} · ${label}` : label);
        }
      }
    } finally {
      carnet.close();
    }
  });
}

// tab always disables the shell's file completion, so directories are listed here.
export function suggestDirectories(context: CompletionContext, complete: Complete): void {
  quietly(() => {
    const partial = context.typedWords.at(-1) ?? '';
    const base = partial.endsWith('/')
      ? partial
      : dirname(partial) === '.'
        ? ''
        : `${dirname(partial)}/`;
    for (const entry of readdirSync(resolve(context.cwd, base || '.'), { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) complete(join(base, entry.name), '');
    }
  });
}

function processContext(): CompletionContext {
  const separator = process.argv.indexOf('--');
  const typedWords = separator === -1 ? [] : splitInlineValues(process.argv.slice(separator + 1));
  return { cwd: process.cwd(), env: process.env, typedWords };
}

const sessions: Handler = (complete) => suggestSessions(processContext(), complete);
const workspaces: Handler = (complete) => suggestWorkspaces(processContext(), complete);
const repos: Handler = (complete) => suggestRepos(processContext(), complete);
const directories: Handler = (complete) => suggestDirectories(processContext(), complete);
const repoNames: Handler = (complete) => suggestRepoNames(processContext(), complete);
const agentKinds: Handler = (complete) => suggestAgentKinds(processContext(), complete);
const agents: Handler = (complete) => suggestAgents(processContext(), complete);
const profiles: Handler = (complete) => suggestProfiles(processContext(), complete);
const kinds: Handler = (complete) => suggestKinds(processContext(), complete);
const presets: Handler = (complete) => suggestPresets(processContext(), complete);
const workflows: Handler = (complete) => suggestWorkflows(processContext(), complete);

const workspace = { ws: workspaces } as const;
const interfaces: Handler = (complete) => {
  complete('claude-code', 'Claude Code in this terminal');
  complete('rucher', 'the Rucher server (preview)');
};

export const completionConfig = {
  subCommands: {
    status: { options: { session: sessions, kind: agentKinds, ...workspace } },
    log: { options: { session: sessions, kind: agentKinds, ...workspace } },
    find: { options: workspace },
    report: { args: { name: agents }, options: { session: sessions, ...workspace } },
    new: { options: { interface: interfaces, ...workspace } },
    tmp: { options: { interface: interfaces, ...workspace } },
    resume: { args: { session: sessions }, options: workspace },
    detach: { args: { session: sessions }, options: workspace },
    fork: { args: { session: sessions }, options: workspace },
    sessions: {
      options: workspace,
      subCommands: {
        list: { options: workspace },
        merge: { args: { from: sessions, into: sessions }, options: workspace },
        move: { args: { session: sessions }, options: { to: workspaces, ...workspace } },
        rename: { args: { session: sessions }, options: workspace },
        promote: { args: { session: sessions }, options: workspace },
        demote: { args: { session: sessions }, options: workspace },
        archive: { args: { session: sessions }, options: workspace },
        clean: { options: workspace },
      },
    },
    ref: {
      options: workspace,
      subCommands: {
        list: { options: { agent: agents, session: sessions, ...workspace } },
        add: { options: { agent: agents, session: sessions, ...workspace } },
        remove: { options: { session: sessions, ...workspace } },
      },
    },
    spec: {
      options: workspace,
      subCommands: {
        import: {
          args: { folder: directories },
          options: { agent: agents, session: sessions, ...workspace },
        },
        remove: {
          args: { folder: directories },
          options: { agent: agents, session: sessions, ...workspace },
        },
        index: {
          args: { folder: directories },
          options: { agent: agents, session: sessions, ...workspace },
        },
        diff: { options: { agent: agents, session: sessions, ...workspace } },
        regen: {
          options: { folder: directories, agent: agents, session: sessions, ...workspace },
        },
        skill: { args: { folder: directories } },
      },
    },
    ws: {
      options: workspace,
      subCommands: {
        rename: { args: { old: workspaces } },
        merge: { args: { from: workspaces, into: workspaces } },
        drop: { args: { name: workspaces } },
        show: { args: { name: workspaces }, options: workspace },
        add: { args: { path: directories }, options: workspace },
        remove: { args: { path: repos }, options: workspace },
        sync: { args: { name: workspaces }, options: workspace },
        edit: { args: { name: workspaces }, options: { repo: repoNames, ...workspace } },
        path: { args: { name: workspaces }, options: workspace },
      },
    },
    config: {
      subCommands: {
        show: { options: { kind: agentKinds, ...workspace } },
        check: { options: workspace },
      },
    },
    server: { subCommands: { chat: { args: { session: sessions } } } },
    profiles: {
      subCommands: {
        list: { options: workspace },
        show: { args: { name: profiles }, options: workspace },
        check: { options: workspace },
      },
    },
    kinds: {
      subCommands: {
        list: { options: workspace },
        show: { args: { name: kinds }, options: workspace },
        check: { options: workspace },
      },
    },
    presets: {
      subCommands: {
        list: { options: workspace },
        show: { args: { name: presets }, options: workspace },
        check: { options: workspace },
      },
    },
    workflows: {
      subCommands: {
        list: { options: workspace },
        show: { args: { name: workflows }, options: workspace },
        check: { options: workspace },
      },
    },
  },
};

export const uncompletedArguments = [
  'status --interval',
  'log --count',
  'find question',
  'find --limit',
  'new name',
  'tmp name',
  'fork name',
  'ref add paths',
  'ref remove ref',
  'spec import --index',
  'spec remove --index',
  'spec index --index',
  'spec diff --since',
  'spec regen ids',
  'spec regen --index',
  'sessions rename name',
  'sessions promote name',
  'ws create name',
  'ws create --repos',
  'ws rename new',
];

export async function setupCompletion(main: CommandDef): Promise<void> {
  const subCommands = await (typeof main.subCommands === 'function'
    ? main.subCommands()
    : main.subCommands);
  const visible = Object.fromEntries(
    Object.entries(subCommands ?? {}).filter(([name]) => !hiddenCommands.has(name)),
  );
  // tab adds its `complete` command to the tree it walks; the walked copy hides internal commands.
  await tab({ ...main, subCommands: visible }, completionConfig);
  const complete = visible['complete'] as CommandDef | undefined;
  if (complete) {
    main.subCommands = {
      ...subCommands,
      complete: {
        ...complete,
        run: (context) => {
          context.rawArgs = splitInlineValues(context.rawArgs);
          return complete.run?.(context);
        },
      },
    };
  }
}
