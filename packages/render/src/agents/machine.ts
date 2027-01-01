// How a machine limit and a wait for room read.

export type PassedLimit =
  | { limit: 'memory'; available: number; least: number }
  | { limit: 'sensor'; name: string; temperature: number; most: number; seconds: number }
  | { limit: 'cpu'; used: number; most: number; seconds: number };

export const WAITING_NOTE = 'waiting for room';
export const PAUSED_NOTE = 'paused';
// A pause asked by the user, the session or the job's orchestrator: only they lift it.
export const PAUSED_ON_REQUEST = 'on request';

export const pausedOnRequest = ({ stopped }: { stopped?: { cause: string } | null | undefined }) =>
  stopped?.cause === PAUSED_ON_REQUEST;

export const OUT_OF_TOKENS = 'out of tokens';

/** Why an agent stopped by a token limit is paused. */
export function tokensCause(until: string | null, now: Date): string {
  return until ? `${OUT_OF_TOKENS}, back ${backAt(new Date(until), now)}` : OUT_OF_TOKENS;
}

function backAt(date: Date, now: Date): string {
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return `at ${time}`;
  return `on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} at ${time}`;
}

const degrees = (value: number) => `${Math.round(value)} °C`;

/** Why an agent was paused, with what was measured then. */
export function pausedCause(passed: PassedLimit): string {
  if (passed.limit === 'memory') {
    return `memory is low: ${Math.round(passed.available)} % available`;
  }
  const lasted = `for ${Math.round(passed.seconds)} s`;
  return passed.limit === 'sensor'
    ? `${passed.name} ${degrees(passed.temperature)} ${lasted}`
    : `processors at ${Math.round(passed.used)} % ${lasted}`;
}

/** The limit that is close, with its value. */
export function limitReading(passed: PassedLimit): string {
  if (passed.limit === 'memory') {
    return `${Math.round(passed.available)} % memory available, limit ${passed.least}`;
  }
  return passed.limit === 'sensor'
    ? `${passed.name} ${degrees(passed.temperature)}, limit ${Math.round(passed.most)}`
    : `processors ${Math.round(passed.used)} %, limit ${passed.most}`;
}

export function stuckSensorText(sensor: string, config: string): string {
  return `${sensor} has stayed at the emergency level: agents stay paused. If this sensor reads high, add "${sensor}" to machine.ignoredSensors in ${config}`;
}

export interface SensorSeen {
  sensor: string;
  // What it passed, and the highest it reached and survived.
  level: number;
  survived: number;
  // Absent while it has not come back under the level.
  times?: number;
  // Another sensor bears its name.
  shared: boolean;
  // Whether a value can be suggested.
  suggested: boolean;
  ceiling: number;
}

export function sensorSeenText(seen: SensorSeen): string {
  const { sensor, level, survived, times, shared, suggested, ceiling } = seen;
  const passed =
    times === undefined
      ? `has stayed past ${degrees(level)}`
      : `passed ${degrees(level)} ${times} times`;
  const text = `${sensor} ${passed}, up to ${degrees(survived)}, with no shutdown.`;
  if (shared) {
    return `${text} Several sensors share this name and their ids move at a reboot: no safe line can be given for it. An entry under this name in machine.sensors gives its limits to all of them, machine.ignoredSensors leaves them all out.`;
  }
  if (!suggested) return `${text} No limit is suggested above ${degrees(ceiling)}.`;
  return times === undefined ? `${text} Change its limits only if it reads high.` : text;
}

export interface SensorLines {
  entries: readonly { key: string; close: number; brake: number }[];
  // What the config already holds around them.
  holds: 'sensors' | 'machine' | 'neither';
  config: string;
  headroom: number;
  ceiling: number;
}

export function sensorLinesText({
  entries,
  holds,
  config,
  headroom,
  ceiling,
}: SensorLines): string {
  const lines = entries
    .map(
      ({ key, close, brake }) => `${JSON.stringify(key)}: { "close": ${close}, "brake": ${brake} }`,
    )
    .join(', ');
  const block = `"sensors": { ${lines} }`;
  const where = {
    sensors: `add inside "machine", "sensors" in ${config}: ${lines}`,
    machine: `add inside "machine" in ${config}: ${block}`,
    neither: `add at the top level of ${config}: "machine": { ${block} }`,
  }[holds];
  return `To change these limits, ${where} (brake is at most ${headroom} °C above the highest survived and never above ${degrees(ceiling)}, close keeps the distance of your close and brake margins).`;
}

export function forceResumeQuestion(name: string, cause: string): string {
  if (cause.startsWith(OUT_OF_TOKENS)) {
    return `Resume ${name} now? It was paused: ${cause}. It is paused again if the tokens are still out.`;
  }
  return `Start ${name} now? It was paused to protect this computer: ${cause}. Starting it by hand can overload this computer.`;
}

export function forceStartQuestion(name: string, level: number, reason: string): string {
  return `Start ${name} now? It waits for room (level ${level}): ${reason}. Starting it without room can overload this computer.`;
}

export type MachineAsk = 'start' | 'pause' | 'resume';

export interface MachineQuestion {
  kind: MachineAsk;
  lead: string;
  job: number;
  choices: readonly { name: string; detail: string }[];
  // The points free to start with, or the limit passed.
  state: string;
  seconds: number;
}

const ASKED: Record<MachineAsk, { ask: string; otherwise: string }> = {
  start: {
    ask: 'Not all your waiting agents fit: pick those to start now, first first. The others wait until more room frees up.',
    otherwise: 'the oldest start first',
  },
  pause: {
    ask: 'Agents are paused one at a time until the limit clears: put yours in the order to pause them.',
    otherwise: 'the costliest is paused first',
  },
  resume: {
    ask: 'Paused agents go on one at a time: put yours in the order to resume them.',
    otherwise: 'the oldest goes on first',
  },
};

export function machineQuestionText(question: MachineQuestion): string {
  const { kind, lead, job, choices, state, seconds } = question;
  const { ask, otherwise } = ASKED[kind];
  const answer = JSON.stringify({ name: lead, pick: choices.map(({ name }) => name) });
  return [
    `<rucher-wake job="${job}">`,
    `From the server, not the human. ${state}. ${ask}`,
    ...choices.map(({ name, detail }) => `- ${name}: ${detail}`),
    `Answer within ${seconds} s with agent_update ${answer} (your order), else ${otherwise}. Then end your turn.`,
    '</rucher-wake>',
  ].join('\n');
}
