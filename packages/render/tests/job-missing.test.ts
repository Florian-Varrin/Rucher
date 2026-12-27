import { describe, expect, test } from 'vite-plus/test';
import { JOB_MISSING, jobCommitFailed, type JobMissingWords } from '../src/index.ts';

// One entry per point, so that a new one does not compile without being read here.
const POINTS: { [Point in keyof typeof JOB_MISSING]: Parameters<(typeof JOB_MISSING)[Point]> } = {
  notStarted: ['s1'],
  blockedStep: ['s1'],
  working: ['alpha'],
  blocked: ['alpha'],
  waits: ['alpha'],
  questions: ['alpha', 2],
  findings: ['alpha', 2],
  verify: ['alpha', [1, 2]],
  notApplied: ['alpha'],
  apply: ['alpha', 'blocked'],
  held: ['commit job 1'],
  byHand: ['alpha'],
  dropped: ['alpha'],
};

// A tool or method (`review_decide`, `apply.check`), a parameter (`commit: false`, `override`).
const NAMES = /\b[a-z]+[_.][a-z]+\b|\b[a-z]+: (true|false)\b|\boverride\b/;

const shown = (words: JobMissingWords) => words.client;

describe('a missing point as a client shows it', () => {
  test.each(Object.entries(POINTS))('%s names no tool or parameter', (point, args) => {
    const words = JOB_MISSING[point as keyof typeof JOB_MISSING] as (
      ...given: unknown[]
    ) => JobMissingWords;
    expect(shown(words(...args))).not.toMatch(NAMES);
  });

  test('a commit that did not go through neither', () => {
    const red = jobCommitFailed('shop-api:\napply.check ran on the whole checkout', false);
    expect(shown(red)).not.toMatch(NAMES);
    expect(shown(jobCommitFailed('Already under way, commit runs apply.check', true))).not.toMatch(
      NAMES,
    );
  });

  test('the tools keep their names', () => {
    expect(JOB_MISSING.byHand('alpha').text).toMatch(NAMES);
    expect(JOB_MISSING.verify('alpha', [1]).text).toMatch(NAMES);
  });
});
