export interface LineDiff {
  added: string[];
  removed: string[];
}

const linesOf = (text: string): string[] => text.trimEnd().split('\n');

// The lines a longest common subsequence leaves out on each side.
export function lineDiff(before: string, after: string): LineDiff {
  const a = linesOf(before);
  const b = linesOf(after);
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i]![j] =
        a[i] === b[j]
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const diff: LineDiff = { added: [], removed: [] };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < b.length && (i === a.length || common[i]![j + 1]! >= common[i + 1]![j]!)) {
      diff.added.push(b[j++]!);
    } else diff.removed.push(a[i++]!);
  }
  return diff;
}

// What an edit did that the current text no longer holds: the lines it added that are gone, and
// those it removed that are back.
export function droppedEdit(before: string, edit: string, current: string): LineDiff {
  const made = lineDiff(before, edit);
  const held = new Set(linesOf(current).map((line) => line.trim()));
  const kept = new Set(linesOf(edit).map((line) => line.trim()));
  return {
    added: made.added.filter((line) => line.trim() && !held.has(line.trim())),
    removed: made.removed.filter(
      (line) => line.trim() && !kept.has(line.trim()) && held.has(line.trim()),
    ),
  };
}
