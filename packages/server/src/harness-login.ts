import { notYet } from './not-yet.ts';

export function harnessLoginHandlers() {
  return {
    'harness.loginStatus': () => notYet('harness.loginStatus'),
    'harness.login': () => notYet('harness.login'),
    'harness.loginCancel': () => notYet('harness.loginCancel'),
  };
}
