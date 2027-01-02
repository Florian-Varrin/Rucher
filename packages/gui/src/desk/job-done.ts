import type {
  JobDoneRefusal,
  MethodName,
  MethodParams,
  MethodResult,
  RequestOptions,
} from '@rucher/protocol';
import { answered, type EarlyEffects, LOST, NOT_CONNECTED } from './early.ts';

export interface JobRef {
  session: string;
  job: number;
}

export interface JobDoneState {
  // The job whose dialog is open.
  open: JobRef | null;
  // All by `session/job`. A draft and a list stay until the job is done.
  drafts: Record<string, string>;
  // With the server's stamp as each was made: they hold while the offer's is the same.
  missing: Record<string, { points: NonNullable<JobDoneRefusal['missing']>; stamp?: string }>;
  asks: Record<string, NonNullable<JobDoneRefusal['ask']> & { stamp?: string }>;
}

type Request = <M extends MethodName>(
  method: M,
  params: MethodParams<M>,
  options?: RequestOptions,
) => Promise<MethodResult<M>>;

// lost: no answer came, and the server may well go on.
export type DoneOutcome = 'done' | 'refused' | 'asked' | 'lost';

export interface JobDone {
  readonly state: JobDoneState;
  start(ref: JobRef): void;
  cancel(): void;
  hide(ref: JobRef): void;
  // Nothing when the job is already being ended.
  // `stamp`: of what the user was shown.
  declare(
    ref: JobRef,
    said: { busy: string; commit?: boolean; stamp?: string | undefined },
  ): Promise<DoneOutcome | undefined>;
}

export const jobKey = ({ session, job }: JobRef): string => `${session}/${job}`;

export const jobSubject = (ref: JobRef): string => `job/${jobKey(ref)}`;

// A commit runs the repository's checks and hooks.
const GESTURE = { timeoutMs: 10 * 60_000 };

export const emptyJobDone = (): JobDoneState => ({
  open: null,
  drafts: {},
  missing: {},
  asks: {},
});

export function createJobDone(
  state: JobDoneState,
  request: Request,
  early: EarlyEffects,
  // Whether the end can still be asked for, as last read.
  offered: (ref: JobRef) => boolean = () => false,
): JobDone {
  const close = (key: string) => {
    if (state.open && jobKey(state.open) === key) state.open = null;
  };
  return {
    state,
    start(ref) {
      // Asked again by the server, as the work may have changed.
      delete state.asks[jobKey(ref)];
      state.open = { session: ref.session, job: ref.job };
    },
    cancel() {
      state.open = null;
    },
    hide(ref) {
      delete state.missing[jobKey(ref)];
    },
    async declare(ref, { busy, commit, stamp }) {
      const key = jobKey(ref);
      const subject = jobSubject(ref);
      if (early.state[subject]?.effect) return undefined;
      if (!early.online()) {
        state.missing[key] = { points: [{ text: NOT_CONNECTED }] };
        close(key);
        return 'refused';
      }
      delete state.missing[key];
      delete state.asks[key];
      const summary = state.drafts[key]?.trim();
      const ask = () =>
        answered(() =>
          request(
            'job.done',
            {
              session: ref.session,
              job: ref.job,
              ...(summary ? { summary } : {}),
              ...(commit === undefined ? {} : { commit }),
              ...(stamp === undefined ? {} : { stamp }),
            },
            GESTURE,
          ),
        );
      let sent;
      try {
        sent = await early.sendOrSay(
          subject,
          { type: 'works', text: busy },
          ask,
          () => offered(ref),
          undefined,
          LOST.job,
        );
      } catch (error) {
        early.clear(subject);
        state.missing[key] = { points: [{ text: (error as Error).message }] };
        close(key);
        return 'lost';
      }
      if (sent.lost) {
        close(key);
        return 'lost';
      }
      let outcome: DoneOutcome = 'done';
      const { refusal } = sent.result;
      if (!refusal) delete state.drafts[key];
      else {
        const data = (refusal as { data?: JobDoneRefusal }).data;
        const at = data?.stamp === undefined ? {} : { stamp: data.stamp };
        if (data?.ask) {
          state.asks[key] = { ...data.ask, ...at };
          outcome = 'asked';
        } else {
          const points = data?.missing ?? [{ text: refusal.message }];
          state.missing[key] = { points, ...at };
          outcome = 'refused';
        }
      }
      // Before the dialog closes, so that the focus returns to what is still there.
      await sent.confirmed;
      if (outcome !== 'asked') close(key);
      return outcome;
    },
  };
}
