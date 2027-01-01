import { notYet } from './not-yet.ts';

export function apiKeyHandlers() {
  return {
    'keys.set': () => notYet('keys.set'),
    'keys.reveal': () => notYet('keys.reveal'),
  };
}
