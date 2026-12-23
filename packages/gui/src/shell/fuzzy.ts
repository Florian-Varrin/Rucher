export const MIN_FUZZY = 3;

const LETTER = /[\p{L}\p{N}]/u;

const letters = (text: string): string[] => Array.from(text.toLowerCase());

// How many pieces of the text the typed letters make, in order; null when they are not in it. A
// piece starts a word, goes on in a word whose start is typed, or has two letters: a letter alone
// in the middle of a word would match nearly anything.
export function fuzzyPieces(typed: string, text: string): number | null {
  const query = letters(typed).filter((letter) => LETTER.test(letter));
  if (query.length < MIN_FUZZY) return null;
  const chars = letters(text);
  const startOf: number[] = [];
  chars.forEach((char, at) => {
    const inside = at > 0 && LETTER.test(char) && LETTER.test(chars[at - 1]!);
    startOf.push(inside ? startOf[at - 1]! : at);
  });
  const known = new Map<string, number>();
  const fewest = (from: number, at: number, opened: number): number => {
    if (from === query.length) return 0;
    const key = `${from} ${at} ${opened}`;
    const before = known.get(key);
    if (before !== undefined) return before;
    let best = Infinity;
    for (let start = at; start < chars.length; start++) {
      const word = startOf[start]!;
      const open = start === word || word === opened;
      for (let size = 1; query[from + size - 1] === chars[start + size - 1]; size++) {
        if (open || size > 1) {
          best = Math.min(best, 1 + fewest(from + size, start + size, open ? word : -1));
        }
        if (from + size === query.length) break;
      }
    }
    known.set(key, best);
    return best;
  };
  const pieces = fewest(0, 0, -1);
  return pieces === Infinity ? null : pieces;
}

// The items found, those in the fewest pieces first.
export function fuzzy<T>(items: readonly T[], nameOf: (item: T) => string, typed: string): T[] {
  return items
    .map((item) => ({ item, pieces: fuzzyPieces(typed, nameOf(item)) }))
    .filter((each): each is { item: T; pieces: number } => each.pieces !== null)
    .sort((left, right) => left.pieces - right.pieces)
    .map(({ item }) => item);
}
