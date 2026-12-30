import { CODE_RULES } from '@rucher/config';
import type { ApplyProvider } from './apply-provider.ts';
import { WORKTREE_PROVIDER } from './code/agent-worktree.ts';
import { gitApplyProvider } from './code/apply-provider.ts';
import {
  prepareReviewTarget,
  rangeProblem,
  removeStaging,
  targetStamp,
} from './code/review-diff.ts';
import type { WorkspaceProvider } from './workspace-provider.ts';

export const WORKSPACE_PROVIDER: WorkspaceProvider = WORKTREE_PROVIDER;

export const applyProvider = (env: NodeJS.ProcessEnv): ApplyProvider => gitApplyProvider(env);

/** What an agent reads when its target names no agent: the job, or a range. */
export const REVIEW_TARGETS = {
  rangeProblem,
  prepare: prepareReviewTarget,
  stamp: targetStamp,
  removeStaging,
};

export type RuleSection = keyof typeof CODE_RULES;

/** A section's generic rules, then what each domain adds to them. */
export function withDomainRules(section: RuleSection, generic: string): string {
  return `${generic}\n${CODE_RULES[section]}`;
}
