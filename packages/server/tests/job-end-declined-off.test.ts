import { test } from 'vite-plus/test';
import { declinedWork } from './job-end-fixture.ts';

test.each(['is off while the job ends'])(
  'work declined at the end of its job is not committed later, when the setting %s',
  declinedWork,
);
