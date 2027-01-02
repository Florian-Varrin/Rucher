import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ConversationFiles,
  type HistoryQuery,
  registerConversationFiles,
  registerHarness,
} from '@rucher/core';
import {
  type Capabilities,
  type Harness,
  type HarnessBinary,
  type LoginState,
  type ModelInfo,
  RucherError,
} from '@rucher/protocol';
import { exists, mkdir, readFile, rucherPaths } from '@rucher/system';
import { startWorker, type Worker } from './child.ts';
import { Conversations, type HistoryPage, lastContext } from './conversation.ts';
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

export interface LoginInfo {
  state: LoginState;
  variable: string | null;
  error: string | null;
}

export interface GrokBuildHarness extends Harness {
  // Whether an account can be used, asked of Grok each time; it also reads the catalogue again.
  account(): Promise<Account>;
  loginStatus(): Promise<LoginInfo>;
  // Starts the browser login and answers once it is waiting, signed in, or refused.
  login(): Promise<LoginInfo>;
  loginCancel(): Promise<LoginInfo>;
  // Resolves when a login under way leaves `wait`.
  loginSettled(): Promise<LoginInfo>;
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
  tellsCommandEnd: false,
};

const PROBE_TIMEOUT_MS = 30_000;
// How long an answer stands before Grok is asked again.
const USABLE_FOR_MS = 60_000;
const REFUSED_FOR_MS = 5_000;
const SDK = '@cursor/sdk';
const SDK_MINIMUM = '1.7.0';
const SDK_BELOW = '2.0.0';

const dataDirectory = (env: NodeJS.ProcessEnv): string =>
  join(rucherPaths(env).data, 'harness', 'grok-build');

function files(directory: (env: NodeJS.ProcessEnv) => string): ConversationFiles {
  return {
    transcriptFiles: ({ id }, env = process.env) => {
      const root = directory(env);
      return [new Conversations(root).path(id), join(root, 'store', id)].filter(exists);
    },
    lastContext,
  };
}

// For a process that only reads and purges what the server's runners wrote.
export function registerGrokBuild(): void {
  registerHarness(grokBuildDialect);
  registerConversationFiles('grok-build', files(dataDirectory));
}

// The SDK the worker would load; absent when it is not installed.
function sdkBinary(worker: string): HarnessBinary | undefined {
  try {
    let folder = dirname(createRequire(worker).resolve(SDK));
    while (dirname(folder) !== folder) {
      const manifest = join(folder, 'package.json');
      if (exists(manifest)) {
        const { name, version } = JSON.parse(readFile(manifest)) as {
          name?: string;
          version?: string;
        };
        if (name === SDK) {
          return {
            name: SDK,
            path: folder,
            version: version ?? null,
            source: 'installed',
            minimum: SDK_MINIMUM,
            below: SDK_BELOW,
            fix: `install ${SDK} ${SDK_MINIMUM} or a later 1.x`,
          };
        }
      }
      folder = dirname(folder);
    }
  } catch {}
  return undefined;
}

type Probed = Extract<FromWorker, { type: 'probed' }>;
type Logged = Extract<FromWorker, { type: 'login' }>;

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

function loginOf(message: Logged): LoginInfo {
  return { state: message.state, variable: message.variable, error: message.error };
}

function askLoginStatus(host: RunnerHost): Promise<LoginInfo> {
  mkdir(host.directory, { recursive: true });
  return new Promise((resolve) => {
    const answer = (info: LoginInfo) => {
      clearTimeout(timer);
      resolve(info);
      void worker.close();
    };
    const failed = (error: string) => answer({ state: 'out', variable: null, error });
    const worker = startWorker(host, workerEnv(host), {
      message: (message) => {
        if (message.type === 'login') answer(loginOf(message));
      },
      exit: (reason) => failed(`Grok Build stopped (${reason})`),
    });
    const timer = setTimeout(() => failed('Grok Build did not answer in time'), PROBE_TIMEOUT_MS);
    worker.send({ type: 'login-status' });
  });
}

export function grokBuildHarness(given: GrokBuildHarnessOptions): GrokBuildHarness {
  const host: RunnerHost = {
    ...given,
    directory: given.directory ?? dataDirectory(given.env),
  };
  registerHarness(grokBuildDialect);
  registerConversationFiles(
    'grok-build',
    files(() => host.directory),
  );
  const conversations = new Conversations(host.directory);
  let catalogue: { infos: ModelInfo[]; items: CatalogueItem[] } | undefined;
  let asked: { at: number; account: Promise<Account>; usable?: boolean } | undefined;
  const forget = () => {
    asked = undefined;
    catalogue = undefined;
  };
  let signing:
    | {
        worker: Worker;
        waiting: { resolve: (info: LoginInfo) => void; settled: boolean }[];
        last: LoginInfo;
      }
    | undefined;
  let lastLogin: LoginInfo | undefined;
  let starting: Promise<LoginInfo> | undefined;
  let cancelStarting = false;
  const settleLogin = (info: LoginInfo, worker?: Worker) => {
    if (!signing) return;
    if (worker && signing.worker !== worker) return;
    signing.last = info;
    lastLogin = info;
    const left: typeof signing.waiting = [];
    for (const waiter of signing.waiting) {
      if (waiter.settled && info.state === 'wait') left.push(waiter);
      else waiter.resolve(info);
    }
    signing.waiting = left;
    if (info.state !== 'wait') {
      const current = signing.worker;
      signing = undefined;
      forget();
      void current.close();
    }
  };
  const startLoginWorker = (first: (info: LoginInfo) => void) => {
    mkdir(host.directory, { recursive: true });
    const worker = startWorker(host, workerEnv(host), {
      message: (message) => {
        if (message.type === 'login') settleLogin(loginOf(message), worker);
      },
      exit: (reason) =>
        settleLogin(
          { state: 'out', variable: null, error: `Grok Build stopped (${reason})` },
          worker,
        ),
    });
    signing = {
      worker,
      waiting: [{ resolve: first, settled: false }],
      last: { state: 'wait', variable: null, error: null },
    };
    worker.send({ type: 'login' });
  };
  const waitUntilSettled = () =>
    new Promise<LoginInfo>((resolve) => signing!.waiting.push({ resolve, settled: true }));
  const ask = async (): Promise<Account> => {
    const { models, failure } = await probe(host);
    if (!models) {
      catalogue = undefined;
      const reason = failureReason(failure ?? { kind: 'other', message: 'no models' }, host.env);
      return { usable: false, reason };
    }
    catalogue = { infos: modelInfos(models), items: models };
    return { usable: true };
  };
  // One process at a time, and none while the last answer stands.
  const read = (): Promise<Account> => {
    const age = asked ? Date.now() - asked.at : 0;
    const stands = asked?.usable === false ? REFUSED_FOR_MS : USABLE_FOR_MS;
    if (asked && (asked.usable === undefined || age < stands)) return asked.account;
    const next: typeof asked = { at: Date.now(), account: ask() };
    asked = next;
    void next.account.then(({ usable }) => {
      next.usable = usable;
      next.at = Date.now();
    });
    return next.account;
  };
  const binary = sdkBinary(
    host.worker ?? fileURLToPath(new URL(`./worker${extname(import.meta.url)}`, import.meta.url)),
  );
  return {
    id: 'grok-build',
    asksThroughRucher: true,
    serverCompacts: true,
    ...(binary ? { binary } : {}),
    capabilities: {
      ...CAPABILITIES,
      effort: (model) => {
        const id = catalogue?.items.find((one) => one.aliases?.includes(model))?.id ?? model;
        return catalogue?.infos.find((one) => one.id === id)?.efforts ?? [];
      },
    },
    account: read,
    loginStatus: async () => {
      if (signing) return signing.last;
      if (!binary) {
        return { state: 'out', variable: null, error: 'Grok Build is not installed' };
      }
      return askLoginStatus(host);
    },
    login: (): Promise<LoginInfo> => {
      if (signing) return Promise.resolve(signing.last);
      if (starting) return starting;
      const next: Promise<LoginInfo> = (async (): Promise<LoginInfo> => {
        cancelStarting = false;
        if (!binary) {
          return { state: 'out', variable: null, error: 'Grok Build is not installed' };
        }
        const current = await askLoginStatus(host);
        if (cancelStarting) return current;
        if (current.state === 'env') return current;
        return new Promise<LoginInfo>((resolve) => startLoginWorker(resolve));
      })().finally(() => {
        starting = undefined;
      });
      starting = next;
      return next;
    },
    loginCancel: async () => {
      if (starting && !signing) {
        cancelStarting = true;
        await starting;
      }
      if (!signing) {
        if (!binary) {
          return { state: 'out', variable: null, error: 'Grok Build is not installed' };
        }
        return askLoginStatus(host);
      }
      if (signing.last.state !== 'wait') return signing.last;
      const done = waitUntilSettled();
      signing.worker.send({ type: 'login-cancel' });
      return done;
    },
    loginSettled: () => {
      if (signing?.last.state === 'wait') return waitUntilSettled();
      if (lastLogin && lastLogin.state !== 'wait') return Promise.resolve(lastLogin);
      return askLoginStatus(host);
    },
    unusable: async () => {
      const account = await read();
      return account.usable ? undefined : account.reason;
    },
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
