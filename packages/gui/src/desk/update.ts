import type { Platform, UpdateOutput } from '../platform/index.ts';

// The lines of `rucher update --json`, as far as they are shown.
export interface UpdatePlan {
  channel: 'beta' | 'latest';
  cli: { installed: string; target: string; change: boolean; note?: string };
  app: {
    installed: string | null;
    target: string | null;
    change: boolean;
    downgrade: boolean;
    note?: string;
  };
  password: boolean;
}

export interface UpdateResult {
  status: 'up-to-date' | 'available' | 'updated' | 'confirm' | 'declined' | 'cancelled' | 'failed';
  app: string | null;
  message: string;
  finish: string[];
  restartApp: boolean;
  working?: { state: 'working' | 'waiting' | 'unknown' }[];
}

export type UpdateView =
  | { phase: 'checking' }
  | { phase: 'offer'; plan: UpdatePlan }
  // The installed CLI cannot do it: the command is to be run by hand. `upToDate`: its own channel
  // has nothing newer.
  | { phase: 'manual'; reason: string; upToDate: boolean }
  | { phase: 'refused'; message: string }
  | {
      phase: 'running';
      step: string | null;
      cancellable: boolean;
      // Silent for too long: the app offers to stop waiting.
      stuck: boolean;
      released: boolean;
      pid: number | null;
    }
  // `count`: null when what is at work cannot be listed.
  | { phase: 'confirm'; message: string; count: number | null }
  | { phase: 'ended'; result: UpdateResult; restart: boolean; problem?: string }
  // The update is gone without saying how it ended.
  | { phase: 'unknown'; errors: string };

export const STATUS_POLL_MS = 500;
// An install says nothing while apt or npm work.
export const STUCK_SECONDS = 5 * 60;

export function manualCommand(...versions: (string | null | undefined)[]): string {
  const beta = versions.some((version) => version?.includes('-beta'));
  return `npm i -g @rucher/cli@${beta ? 'beta' : 'latest'}`;
}

interface Line {
  type?: string;
  step?: string;
  state?: string;
}

function linesOf(output: string): Line[] {
  return output.split('\n').flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === 'object' ? [value as Line] : [];
    } catch {
      return [];
    }
  });
}

function runningView(status?: UpdateOutput): UpdateView {
  const steps = linesOf(status?.output ?? '').filter((line) => line.type === 'step');
  const late = steps.some(
    ({ step, state }) =>
      step === 'cli' ||
      step === 'app' ||
      step === 'start' ||
      (step === 'password' && state === 'done'),
  );
  const released = status?.released === true;
  return {
    phase: 'running',
    step: steps.at(-1)?.step ?? null,
    cancellable: !late,
    stuck: !released && (status?.silent ?? 0) >= STUCK_SECONDS,
    released,
    pid: status?.pid ?? null,
  };
}

function messageOf(error: unknown): string {
  return String((error as Error)?.message ?? error);
}

export interface Updates {
  // Asks what an update would change, unless one is already shown.
  look(): Promise<void>;
  start(yes: boolean): Promise<void>;
  // Takes up the update started before this page.
  resume(): Promise<void>;
  // Whether the app must wait for an update; one that runs is followed.
  waiting(): Promise<boolean>;
  cancel(): Promise<void>;
  // Stops waiting for a silent update.
  release(): Promise<void>;
  dismiss(): Promise<void>;
  // `keep` saves what a restart would lose, and tells whether it could.
  restartApp(keep: () => Promise<boolean>): Promise<void>;
  // Drops what only served to start an update.
  forgetOffer(): void;
  stop(): void;
}

export function createUpdates(
  platform: Platform,
  state: { update: UpdateView | null },
  // The app no longer has to wait.
  freed: () => void,
): Updates {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const shown = () =>
    ['running', 'confirm', 'ended', 'unknown'].includes(state.update?.phase ?? '');

  function follow(status?: UpdateOutput): void {
    state.update = runningView(status);
    stopped = false;
    timer ??= setTimeout(() => void poll(), STATUS_POLL_MS);
  }

  async function poll(): Promise<void> {
    const status = await platform.update!.status().catch(() => undefined);
    timer = undefined;
    if (stopped) return;
    if (status === null) state.update = null;
    else if (status === undefined || status.running) {
      // A status that cannot be read is asked again.
      if (status) follow(status);
      else timer = setTimeout(() => void poll(), STATUS_POLL_MS);
      return;
    } else await end(status);
    freed();
  }

  async function end({ output, errors, cancelled }: UpdateOutput): Promise<void> {
    const result = linesOf(output).find((line) => line.type === 'result') as
      | (Line & UpdateResult)
      | undefined;
    if (!result && cancelled) {
      // Interrupted before it could answer: it was still downloading.
      const message = 'Cancelled, nothing changed';
      state.update = {
        phase: 'ended',
        result: { status: 'cancelled', app: null, message, finish: [], restartApp: false },
        restart: false,
      };
      return;
    }
    if (!result) {
      state.update = { phase: 'unknown', errors: errors.trim() };
      return;
    }
    if (result.status === 'confirm') {
      const working = result.working ?? [];
      const count = working.some((item) => item.state === 'unknown') ? null : working.length;
      state.update = { phase: 'confirm', message: result.message, count };
      return;
    }
    const app = await platform.version?.().catch(() => null);
    state.update = { phase: 'ended', result, restart: result.restartApp && result.app !== app };
  }

  async function look(): Promise<void> {
    if (!platform.update || shown() || state.update?.phase === 'checking') return;
    state.update = { phase: 'checking' };
    const next = await platform.update.check().then(
      ({ output, errors }): UpdateView => {
        const lines = linesOf(output);
        const result = lines.find((line) => line.type === 'result') as
          | (Line & UpdateResult)
          | undefined;
        const plan = lines.find((line) => line.type === 'plan') as (Line & UpdatePlan) | undefined;
        // A CLI without `update` answers no result.
        if (!result) return { phase: 'manual', reason: errors.trim(), upToDate: false };
        if (result.status === 'available' && plan) return { phase: 'offer', plan };
        if (result.status === 'up-to-date') {
          const reason = plan?.cli.note ?? 'Its channel has nothing newer';
          return { phase: 'manual', reason, upToDate: true };
        }
        return { phase: 'refused', message: result.message };
      },
      (error): UpdateView => ({ phase: 'manual', reason: messageOf(error), upToDate: false }),
    );
    if (state.update?.phase === 'checking') state.update = next;
  }

  async function dismiss(): Promise<void> {
    await platform.update?.dismiss().catch(() => {});
    state.update = null;
  }

  return {
    look,
    async start(yes) {
      if (!platform.update || state.update?.phase === 'running') return;
      state.update = runningView();
      try {
        await platform.update.start(yes);
      } catch (error) {
        state.update = { phase: 'refused', message: messageOf(error) };
        return;
      }
      follow();
    },
    async resume() {
      const status = await platform.update?.status().catch(() => null);
      if (!status) return;
      if (status.running) follow(status);
      else {
        await end(status);
        // A question left unanswered lists agents as they were then.
        if (state.update?.phase === 'confirm') await dismiss();
      }
    },
    async waiting() {
      const status = await platform.update?.status().catch(() => null);
      if (!status?.running) return false;
      follow(status);
      return !status.released;
    },
    async cancel() {
      await platform.update?.cancel();
    },
    async release() {
      await platform.update?.release();
      freed();
    },
    dismiss,
    async restartApp(keep) {
      if (await keep()) await platform.update?.restartApp();
      else if (state.update?.phase === 'ended') {
        state.update.problem =
          'Some unsent text would be lost, in a message, an answer, a launch or the summary of a job: the app was not restarted. Send it or clear it first.';
      }
    },
    forgetOffer() {
      if (!shown()) state.update = null;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
