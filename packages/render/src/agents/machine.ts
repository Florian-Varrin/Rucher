// How a machine limit and a wait for room read.

export type PassedLimit =
  | { limit: 'memory'; available: number; least: number }
  | { limit: 'sensor'; name: string; temperature: number; critical: number; seconds: number }
  | { limit: 'cpu'; used: number; most: number; seconds: number };

export const WAITING_NOTE = 'waiting for room';
export const PAUSED_NOTE = 'paused';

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
    ? `${passed.name} ${degrees(passed.temperature)}, limit ${Math.round(passed.critical)}`
    : `processors ${Math.round(passed.used)} %, limit ${passed.most}`;
}

export function stuckSensorText(sensor: string, config: string): string {
  return `${sensor} has stayed at the emergency level: agents stay paused. If this sensor reads high, add "${sensor}" to machine.ignoredSensors in ${config}`;
}

export function forceResumeQuestion(name: string, cause: string): string {
  return `Start ${name} now? It was paused to protect this computer: ${cause}. Starting it by hand can overload this computer.`;
}

export function forceStartQuestion(name: string, level: number, reason: string): string {
  return `Start ${name} now? It waits for room (level ${level}): ${reason}. Starting it without room can overload this computer.`;
}
