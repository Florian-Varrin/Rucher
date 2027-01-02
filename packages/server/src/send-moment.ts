import {
  type QueuedMessage as Row,
  wakeNotice,
  wakeNoticeText,
  type WakeMoment,
} from '@rucher/core';
import { type QueuedMessage, type SendMoment, type SendTiming, slashName } from '@rucher/protocol';

const LABELS: Record<SendMoment, string> = {
  turn: 'After turn',
  call: 'After this call',
  now: 'Now',
};
const MOMENTS = Object.keys(LABELS) as SendMoment[];

export interface TimingFacts {
  // A runner serves the session.
  open: boolean;
  running: boolean;
  steer: 'none' | 'text' | 'full';
  // The harness can give back a message it holds.
  withdraws: boolean;
  // Messages slipped into the turn and not read yet.
  forced: readonly string[];
  // The message being sent at once.
  now: string | undefined;
}

function reasonsFor(row: Row, facts: TimingFacts): Partial<Record<SendMoment, string>> {
  if (facts.now === row.id) {
    const reason = 'It is being sent now';
    return { turn: reason, call: reason };
  }
  const reasons: Partial<Record<SendMoment, string>> = {};
  if (row.state === 'forced') {
    if (!facts.withdraws) {
      const reason = 'This harness cannot take back a message it holds';
      return { turn: reason, now: reason };
    }
  } else {
    const call = noSteer(row, facts);
    if (call) reasons.call = call;
  }
  if (facts.running && row.kind === 'wake') {
    reasons.now = 'What an agent hands over never cuts a turn';
  } else if (facts.running && !facts.withdraws && facts.forced.some((id) => id !== row.id)) {
    reasons.now = 'This harness cannot take back the other message slipped into the turn';
  }
  return reasons;
}

function noSteer(row: Row, facts: TimingFacts): string | undefined {
  if (!facts.open) return 'The session is not open';
  if (!facts.running) return 'No turn is running';
  if (row.kind === 'wake') return 'What an agent hands over waits for the turn to end';
  if (row.kind === 'server' && slashName(row.text) !== null) {
    return 'A command takes a turn of its own';
  }
  if (facts.steer === 'none') return 'This harness cannot add a message to a running turn';
  if (facts.steer === 'text' && row.images) {
    return 'This harness cannot add images to a running turn';
  }
  return undefined;
}

/** When a waiting message goes out, and when else it could. */
export function timingOf(row: Row, facts: TimingFacts): SendTiming {
  const chosen: SendMoment =
    facts.now === row.id ? 'now' : row.state === 'forced' ? 'call' : 'turn';
  const reasons = reasonsFor(row, facts);
  const from = MOMENTS.indexOf(chosen);
  const next = [...MOMENTS.slice(from + 1), ...MOMENTS.slice(0, from)].find(
    (moment) => !reasons[moment],
  );
  return {
    chosen,
    ...(next ? { next } : {}),
    options: MOMENTS.map((moment) => ({
      moment,
      label: LABELS[moment],
      ...(reasons[moment] ? { unavailable: reasons[moment] } : {}),
    })),
  };
}

export interface QueuePlace {
  held: boolean;
  // Other messages go out before it.
  behind: boolean;
}

function momentOf(timing: SendTiming, facts: TimingFacts, place: QueuePlace): WakeMoment {
  if (timing.chosen === 'now') return 'sending';
  if (timing.chosen === 'call') return 'reading';
  if (facts.running && !place.held) return place.behind ? 'after' : 'turn';
  if (timing.next !== 'now') return 'held';
  return facts.open ? 'heldOrNow' : 'closed';
}

/** What a waiting message the server wrote says of itself. */
export function noticeOf(row: Row, facts: TimingFacts, place: QueuePlace): QueuedMessage['notice'] {
  const notice = row.kind === 'wake' ? wakeNotice(row.text) : undefined;
  if (!notice) return undefined;
  const { title, details, removal } = notice;
  const text = wakeNoticeText(notice, momentOf(timingOf(row, facts), facts, place));
  return { title, text, ...(details ? { details } : {}), removal };
}
