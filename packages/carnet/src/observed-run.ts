// What a harness reports it runs: a model or an effort it names replaces the row's, except a
// model the row already holds under keepModel.
export interface ObservedRun {
  model?: string | undefined;
  effort?: string | undefined;
  // An alias given at launch stays: launch checks compare a fork's run with its parent's as given.
  keepModel?: boolean | undefined;
}

export interface RunColumns {
  model: string | null;
  effort: string | null;
}

/** The columns to write, or undefined when the row already says the same. */
export function observedColumns(current: RunColumns, run: ObservedRun): RunColumns | undefined {
  const model = run.model && !(run.keepModel && current.model !== null) ? run.model : current.model;
  const effort = run.effort ?? current.effort;
  if (model === current.model && effort === current.effort) return undefined;
  return { model, effort };
}
