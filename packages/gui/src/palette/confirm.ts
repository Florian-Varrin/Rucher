// A confirm action arms on its first pick and runs on the second, if nothing disarmed it between.
export function pickOutcome(
  action: { id: string; confirm?: string | undefined },
  armed: string | null,
): { run: boolean; armed: string | null } {
  if (action.confirm && armed !== action.id) return { run: false, armed: action.id };
  return { run: true, armed: null };
}
