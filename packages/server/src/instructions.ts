import { notYet } from './not-yet.ts';

export function instructionHandlers() {
  return {
    'instructions.list': () => notYet('instructions.list'),
    'instructions.show': () => notYet('instructions.show'),
    'instructions.save': () => notYet('instructions.save'),
    'instructions.rename': () => notYet('instructions.rename'),
    'instructions.delete': () => notYet('instructions.delete'),
  };
}
