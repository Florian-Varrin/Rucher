const CONTEXT = 2;

interface Line {
  mark: ' ' | '-' | '+';
  text: string;
}

function compared(before: readonly string[], after: readonly string[]): Line[] {
  const common = Array.from({ length: before.length + 1 }, () =>
    Array.from<number>({ length: after.length + 1 }).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      common[i]![j] =
        before[i] === after[j]
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const lines: Line[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      lines.push({ mark: ' ', text: before[i]! });
      i++;
      j++;
    } else if (
      i < before.length &&
      (j >= after.length || common[i + 1]![j]! >= common[i]![j + 1]!)
    ) {
      lines.push({ mark: '-', text: before[i++]! });
    } else {
      lines.push({ mark: '+', text: after[j++]! });
    }
  }
  return lines;
}

/** A line diff in unified form; empty when both read the same. */
export function planDiff(before: string, after: string): string {
  const lines = compared(before.trimEnd().split('\n'), after.trimEnd().split('\n'));
  const changed = lines.flatMap((line, index) => (line.mark === ' ' ? [] : [index]));
  const hunks: [number, number][] = [];
  for (const index of changed) {
    const start = Math.max(0, index - CONTEXT);
    const end = Math.min(lines.length, index + CONTEXT + 1);
    const last = hunks.at(-1);
    if (last && start <= last[1]) last[1] = end;
    else hunks.push([start, end]);
  }
  return hunks
    .map(([start, end]) => {
      const range = (other: '-' | '+') => {
        const skipped = lines.slice(0, start).filter((line) => line.mark !== other).length;
        const length = lines.slice(start, end).filter((line) => line.mark !== other).length;
        return `${length ? skipped + 1 : skipped},${length}`;
      };
      const body = lines.slice(start, end).map((line) => `${line.mark}${line.text}`);
      return [`@@ -${range('+')} +${range('-')} @@`, ...body].join('\n');
    })
    .join('\n');
}
