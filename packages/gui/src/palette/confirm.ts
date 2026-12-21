// A confirm action arms on its first pick and runs on the second, if nothing disarmed it between.
export function pickOutcome(
  action: { id: string; confirm?: string | undefined },
  armed: string | null,
): { run: boolean; armed: string | null } {
  if (action.confirm && armed !== action.id) return { run: false, armed: action.id };
  return { run: true, armed: null };
}

// Enter runs the armed confirm when there is one, else the first filtered action.
export function enterPick<T extends { id: string }>(
  items: readonly T[],
  armed: string | null,
): T | undefined {
  return (armed && items.find((item) => item.id === armed)) || items[0];
}
