import { notYet } from './not-yet.ts';

export function presetHandlers() {
  return {
    'presets.show': () => notYet('presets.show'),
    'presets.check': () => notYet('presets.check'),
    'presets.save': () => notYet('presets.save'),
    'presets.customize': () => notYet('presets.customize'),
    'presets.delete': () => notYet('presets.delete'),
    'presets.rename': () => notYet('presets.rename'),
    'presets.original': () => notYet('presets.original'),
  };
}
