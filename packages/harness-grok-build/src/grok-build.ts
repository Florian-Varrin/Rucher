import { join } from 'node:path';
import { type HistoryQuery, registerHarness } from '@rucher/core';
import { type Capabilities, type Harness, type ModelInfo, RucherError } from '@rucher/protocol';
import { mkdir, rucherPaths } from '@rucher/system';
import { startWorker } from './child.ts';
import { Conversations, type HistoryPage } from './conversation.ts';
import { grokBuildDialect } from './dialect.ts';
import { removeStartFolder, startFolder, startFolders } from './folder.ts';
import type { FromWorker } from './ipc.ts';
import { type CatalogueItem, modelInfos } from './models.ts';
import { failureReason, GrokBuildRunner, type RunnerHost, workerEnv } from './runner.ts';

export interface GrokBuildHarnessOptions extends Omit<RunnerHost, 'directory'> {
  // `harness/grok-build` under Rucher's data folder when absent.
  directory?: string;
}

export type Account = { usable: true } | { usable: false; reason: string };

export interface GrokBuildHarness extends Harness {
  // Whether an account can be used, asked of Grok each time; it also reads the catalogue again.
  account(): Promise<Account>;
  history(id: string, cwd: string, query: HistoryQuery): Promise<HistoryPage>;
}

const CAPABILITIES: Omit<Capabilities, 'effort'> = {
  fork: false,
  resume: true,
  steer: 'text',
  permission: 'hook',
  permissionModes: ['default', 'auto'],
  worktree: 'rucher',
  recovery: ['resume'],
  multiRoot: true,
  writeFence: false,
  subagents: false,
  images: true,
  cost: false,
  compact: true,
  compactFocus: false,
  reasoning: true,
  delivery: true,
  setCompactAt: true,
  promptSuggestions: false,
};

const PROBE_TIMEOUT_MS = 30_000;

type Probed = Extract<FromWorker, { type: 'probed' }>;

// A worker started to ask about the account: it costs a process and no tokens.
function probe(host: RunnerHost): Promise<Probed> {
  mkdir(host.directory, { recursive: true });
  return new Promise((resolve) => {
    const answer = (probed: Probed) => {
      clearTimeout(timer);
      resolve(probed);
      void worker.close();
    };
    const failed = (message: string) =>
      answer({ type: 'probed', failure: { kind: 'other', message } });
    const worker = startWorker(host, workerEnv(host), {
      message: (message) => {
        if (message.type === 'probed') answer(message);
      },
      exit: (reason) => failed(`Grok Build stopped (${reason})`),
    });
    const timer = setTimeout(() => failed('Grok Build did not answer in time'), PROBE_TIMEOUT_MS);
    worker.send({ type: 'probe' });
  });
}

export function grokBuildHarness(given: GrokBuildHarnessOptions): GrokBuildHarness {
  const host: RunnerHost = {
    ...given,
    directory: given.directory ?? join(rucherPaths(given.env).data, 'harness', 'grok-build'),
  };
  registerHarness(grokBuildDialect);
  const conversations = new Conversations(host.directory);
  let catalogue: { infos: ModelInfo[]; items: CatalogueItem[] } | undefined;
  const read = async (): Promise<Account> => {
    const { models, failure } = await probe(host);
    if (!models) {
      catalogue = undefined;
      const reason = failureReason(failure ?? { kind: 'other', message: 'no models' }, host.env);
      return { usable: false, reason };
    }
    catalogue = { infos: modelInfos(models), items: models };
    return { usable: true };
  };
  return {
    id: 'grok-build',
    asksThroughRucher: true,
    capabilities: {
      ...CAPABILITIES,
      effort: (model) => {
        const id = catalogue?.items.find((one) => one.aliases?.includes(model))?.id ?? model;
        return catalogue?.infos.find((one) => one.id === id)?.efforts ?? [];
      },
    },
    account: read,
    models: async () => {
      if (!catalogue) {
        const account = await read();
        if (!account.usable) throw new RucherError('HARNESS_UNAVAILABLE', account.reason);
      }
      return catalogue!.infos;
    },
    start: (opts) => new GrokBuildRunner(host, opts, conversations),
    resume: (id, opts) => new GrokBuildRunner(host, opts, conversations, id),
    lastImage: (id) => conversations.lastImage(id),
    discardAgent: (agent, runDirectory) =>
      removeStartFolder(startFolder(startFolders(host.directory, runDirectory), agent, '')),
    history: (id, _cwd, query) => Promise.resolve(conversations.page(id, query)),
  };
}
