// Where a step of a job stands, in a few words and then in a sentence.

export const STEP_TEXT = {
  applied: 'applied',
  done: 'accepted',
  skipped: 'skipped',
  blocked: 'blocked',
  ready: 'ready',
  confirm: 'ready · waits for your yes',
  stopped: 'ready · job stopped',
  closed: 'ready · session closed',
  work: 'at work',
  machine: 'held by the machine',
  down: 'stopped',
  handedIn: 'handed in',
  applying: 'handed in · being applied',
  applyWaits: 'handed in · apply waits',
  paused: 'waits',
  again: 'ready to check again',
  added: 'not approved yet',
} as const;

export const stepWaitsText = (titles: readonly string[]) =>
  titles.length === 1 ? `waits for ${titles[0]}` : `waits for ${titles.length} steps`;
export const stepOnYouText = (state: string) =>
  state === STEP_TEXT.work ? 'waits on you' : `${state} · waits on you`;
export const stepOnOwnerText = (state: string, owner: string) =>
  state === STEP_TEXT.work ? `→ ${owner}` : `${state} · → ${owner}`;
export const stepHeldText = (titles: readonly string[]) =>
  `${STEP_TEXT.handedIn} · ${stepWaitsText(titles)}`;
export const sentBackText = 'sent back';
export const stepRoundText = (state: string, round: number, rounds: number | undefined) =>
  `${state} · round ${round}${rounds === undefined ? '' : ` of ${rounds}`}`;

export const STEP_WHY = {
  ready: 'Ready: the server starts it.',
  closed: 'Ready: it starts once the session is resumed.',
  stopped: 'The job is stopped: no step starts until it goes on.',
  room: 'no room on this machine yet',
  added: 'Not in the approved plan: it starts only once this version is approved.',
} as const;

export const stepWaitsWhy = (titles: readonly string[]) => `Waits for ${titles.join(', ')}.`;
export const stepConfirmWhy = (wave: number, steps: readonly string[]) =>
  `Waits for your yes to start wave ${wave}: ${steps.join(', ')}.`;
export const stepPausedWhy = (cause: string) => `Paused: ${cause}`;
export const stepAgainWhy = (agent: string) => `Checks again once you send ${agent} back to it.`;
export const stepBlockedOnWhy = (agent: string, on: string) => `${agent} waits for ${on}`;
export const stepBlockedWhy = (agent: string) => `${agent} is blocked`;
export const stepClosedWhy = (agent: string) => `${agent} was closed without delivering`;

export const stepChangedText = (version: number) => `changed in version ${version}`;
export const stepAddedText = (version: number) => `new in version ${version}`;

export const unreadableAmendmentText = (version: number) =>
  `Version ${version} waits for approval: it has no steps to show`;

export function amendmentText(
  version: number,
  changed: number,
  added: number,
  removed: readonly string[],
): string {
  const parts = [
    changed ? `${changed} step${changed === 1 ? '' : 's'} changed` : '',
    added ? `${added} new` : '',
    removed.length ? `removes ${removed.join(', ')}` : '',
  ].filter(Boolean);
  return `Version ${version} waits for approval: ${parts.join(', ') || 'no step differs'}`;
}
