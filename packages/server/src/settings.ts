import { notYet } from './not-yet.ts';

export function settingsHandlers() {
  return {
    'settings.list': () => notYet('settings.list'),
    'settings.set': () => notYet('settings.set'),
    'settings.reset': () => notYet('settings.reset'),
    'settings.undo': () => notYet('settings.undo'),
  };
}
