import { reactive } from 'vue';
import { createEarly, type EarlyEffects, type EarlyState } from '../src/desk/early.ts';

// For a fake desk, whose reads are over as soon as asked.
export function fakeEarly(): EarlyEffects {
  const early: EarlyEffects = createEarly({
    state: reactive<EarlyState>({}),
    online: () => true,
    read: () => {
      early.reading('state')();
      early.reading('sessions')();
    },
  });
  return early;
}
