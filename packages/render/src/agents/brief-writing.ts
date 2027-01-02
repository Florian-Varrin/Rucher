export const PLAN_SPEC_RULE =
  "Before writing the plan, read with `spec_read` the entries your task needs, and put the useful ones in each step's `refs` (`id` or `id#start of a section title`).";

export const BRIEF_WRITING_RULE = [
  "A brief, whether a launch's mission or a step's `brief`, is a few lines for a reader who has not seen the discussion. A launch's mission is the goal, with why, done and budget in their own fields:",
  '- goal: what there is to get, and what to return;',
  '- why: the reason, and the constraints and choices settled in the discussion;',
  '- done: how one sees it is finished; for a change of code, it names the tests linked to the change, never a whole package’s nor the full suite;',
  '- budget, only when one was set: the tokens and time the agent may spend;',
  "- refs: what it needs to work, by reference, never copied: a file by its absolute path, or a piece of an attached spec as `id` or `id#start of its title` (at a launch, as a doc attachment's path).",
  'Say the goal, why and done, not steps to follow: the agent chooses its path. Give the load level with the launch or on the step, not in the brief.',
].join('\n');
