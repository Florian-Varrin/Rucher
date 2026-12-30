// Where the arrows run: forward ones turn in the gap before their target, loops go back below the
// cards, and nothing vertical crosses a column anywhere but in a gap.

export const CARD = { width: 200, height: 112 };
export const LOOP_LABEL = 132;
const LABEL_HEIGHT = 20;
const GAP = 40;
const PITCH = 176;
const PAD = 24;
// Between two vertical lines of one gap.
const SLOT = 20;
// How far below a card a loop may run; none meets the middle of a card half a row lower.
const DEPTHS = [28, 48, 16];
// Below every card, for a loop with no free way between them.
const UNDER = 28;
// Half a card, in columns.
const HALF = 0.42;
// The entry of a target whose level line another arrow already uses.
const SHIFT = 12;

export type Point = readonly [number, number];

export interface Spot {
  id: string;
  column: number;
  row: number;
}

export interface Link {
  from: string;
  to: string;
}

export interface Routes {
  // The left of each card.
  left: (column: number) => number;
  top: (row: number) => number;
  edges: (Link & { points: Point[] })[];
  loops: (Link & { points: Point[]; label: { x: number; y: number } })[];
  width: number;
  height: number;
}

const top = (row: number) => PAD + row * PITCH;
const middle = (spot: Spot) => top(spot.row) + CARD.height / 2;
const bottom = (spot: Spot) => top(spot.row) + CARD.height;

interface Run {
  y: number;
  // In columns: a card's middle is its column, the gap before it half a column less.
  from: number;
  to: number;
  apart: number;
}

interface Way {
  link: Link;
  from: Spot;
  to: Spot;
  // The heights of its level parts, from its source to its target.
  levels: number[];
  // The gaps its vertical parts run in, one fewer than `levels`.
  gaps: number[];
}

function waysBack(spots: ReadonlyMap<string, Spot>, loops: readonly Link[], forward: Run[]): Way[] {
  const cards = [...spots.values()];
  const runs = [...forward];
  const floor = Math.max(0, ...cards.map(bottom)) + UNDER;

  const run = (a: number, b: number, y: number, apart = 12): Run => ({
    y,
    from: Math.min(a, b),
    to: Math.max(a, b),
    apart,
  });
  // An end in a gap may lie anywhere across it, once each line has its place.
  const reachOf = ({ from, to }: Run) => [
    from % 1 === 0 ? from : from - 0.1,
    to % 1 === 0 ? to : to + 0.1,
  ];
  const beside = (part: Run) => {
    const [from, to] = reachOf(part);
    return runs.filter((other) => {
      const [start, end] = reachOf(other);
      return from! < end! && start! < to!;
    });
  };
  const free = (part: Run) =>
    !beside(part).some((other) => Math.abs(part.y - other.y) < other.apart);
  const clear = ({ from, to, y }: Run) =>
    !cards.some(
      (card) =>
        from < card.column + HALF &&
        card.column - HALF < to &&
        y > top(card.row) - LABEL_HEIGHT / 2 &&
        y < bottom(card) + LABEL_HEIGHT / 2,
    );
  const drop = (column: number, from: number, to: number) =>
    !cards.some((card) => card.column === column && top(card.row) < to && bottom(card) > from);
  // The first free height below a card for a level part from it to a gap.
  const stub = (spot: Spot, gap: number): number | undefined =>
    DEPTHS.map((depth) => bottom(spot) + depth).find((y) => {
      const part = run(spot.column, gap - 0.5, y);
      return clear(part) && free(part);
    });

  // In a band with no free height left, the one furthest from the lines already there.
  const tight = (spot: Spot, gap: number): number => {
    const others = beside(run(spot.column, gap - 0.5, 0));
    const room = (y: number) => Math.min(...others.map((other) => Math.abs(y - other.y)));
    return Array.from({ length: 25 }, (_, index) => bottom(spot) + 8 + 2 * index).reduce(
      (best, y) => (room(y) > room(best) ? y : best),
    );
  };

  const route = (link: Link, from: Spot, to: Spot): Way => {
    for (const depth of DEPTHS) {
      const y = Math.max(bottom(from), bottom(to)) + depth;
      const part = run(from.column, to.column, y);
      if (
        clear(part) &&
        free(part) &&
        drop(from.column, bottom(from), y) &&
        drop(to.column, bottom(to), y)
      ) {
        return { link, from, to, levels: [y], gaps: [] };
      }
    }
    const after = from.column > to.column;
    const near = from.column === to.column ? from.column + 1 : from.column + (after ? 0 : 1);
    const far = from.column === to.column ? to.column + 1 : to.column + (after ? 1 : 0);
    for (const gap of new Set([far, near])) {
      const start = stub(from, gap);
      const end = stub(to, gap);
      if (start !== undefined && end !== undefined) {
        return { link, from, to, levels: [start, end], gaps: [gap] };
      }
    }
    const start = stub(from, near) ?? tight(from, near);
    const end = stub(to, far) ?? tight(to, far);
    let low = floor;
    while (!free(run(near - 0.5, far - 0.5, low))) low += LABEL_HEIGHT + 2;
    return { link, from, to, levels: [start, low, end], gaps: [near, far] };
  };

  return loops.map((link) => {
    const way = route(link, spots.get(link.from)!, spots.get(link.to)!);
    const stops = [way.from.column, ...way.gaps.map((gap) => gap - 0.5), way.to.column];
    runs.push(...way.levels.map((y, index) => run(stops[index]!, stops[index + 1]!, y)));
    return way;
  });
}

// Where each loop meets the bottom of its cards: several on one card spread so that none crosses
// another, those heading left first.
function ports(ways: readonly Way[]): (way: Way, end: 'from' | 'to') => number {
  const ends = new Map<string, { key: string; side: number; depth: number }[]>();
  for (const [index, way] of ways.entries()) {
    for (const end of ['from', 'to'] as const) {
      const spot = way[end];
      const other = end === 'from' ? way.to : way.from;
      const next = way.gaps[end === 'from' ? 0 : way.gaps.length - 1];
      const side = Math.sign((next === undefined ? other.column : next - 0.5) - spot.column) || 1;
      const depth = way.levels[end === 'from' ? 0 : way.levels.length - 1]! - bottom(spot);
      const list = ends.get(spot.id) ?? [];
      list.push({ key: `${index} ${end}`, side, depth });
      ends.set(spot.id, list);
    }
  }
  const offsets = new Map<string, number>();
  for (const list of ends.values()) {
    list.sort((a, b) => a.side - b.side || (a.side < 0 ? a.depth - b.depth : b.depth - a.depth));
    const spacing = Math.min(32, 160 / list.length);
    for (const [index, { key }] of list.entries()) {
      offsets.set(key, (index - (list.length - 1) / 2) * spacing);
    }
  }
  return (way, end) => offsets.get(`${ways.indexOf(way)} ${end}`)!;
}

// The order of the turning lines of one gap: a target whose level another arrow runs along on its
// way to a second target turns after that one, or enters a little lower when both would.
function turns(targets: Spot[], sources: ReadonlyMap<string, Spot[]>) {
  const shifted = new Set<string>();
  const order: Spot[] = [];
  const left = [...targets].sort((a, b) => a.row - b.row);
  const waits = (target: Spot) =>
    left.some(
      (other) =>
        other !== target &&
        sources
          .get(other.id)!
          .some(
            (source) =>
              source.row === target.row &&
              sources.get(target.id)!.some((second) => second.id !== source.id),
          ),
    );
  while (left.length > 0) {
    let at = left.findIndex((target) => !waits(target));
    if (at < 0) {
      at = 0;
      shifted.add(left[0]!.id);
    }
    order.push(...left.splice(at, 1));
  }
  return { order, shifted };
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const meets = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const boxOf = ([x1, y1]: Point, [x2, y2]: Point): Box => ({
  x: Math.min(x1, x2),
  y: Math.min(y1, y2),
  width: Math.abs(x2 - x1) || 1,
  height: Math.abs(y2 - y1) || 1,
});

const segments = (points: readonly Point[]): [Point, Point][] =>
  points.slice(1).map((point, index) => [points[index]!, point]);

// Each label on a stretch of its line no other loop runs above or below, where there is one.
function labels(loops: readonly Point[][], cards: readonly Box[]): { x: number; y: number }[] {
  const placed: Box[] = [];
  const level = (points: readonly Point[]) => segments(points).filter(([a, b]) => a[1] === b[1]);
  return loops.map((points, index) => {
    const others = loops.filter((_, other) => other !== index);
    const taken = others.flatMap(level).map(([a, b]) => boxOf(a, b));
    const lines = others.flatMap(segments).map(([a, b]) => boxOf(a, b));
    const runs = level(points)
      .map(([a, b]) => ({ ...boxOf(a, b), y: a[1] }))
      .sort((a, b) => b.width - a.width);
    const box = (middle: number, y: number): Box => ({
      x: middle - LOOP_LABEL / 2,
      y: y - LABEL_HEIGHT / 2,
      width: LOOP_LABEL,
      height: LABEL_HEIGHT,
    });
    const alone = runs.flatMap((run) => {
      let stretches = [[run.x, run.x + run.width]];
      for (const other of taken) {
        stretches = stretches.flatMap(([a, b]) => [
          [a!, Math.min(b!, other.x)],
          [Math.max(a!, other.x + other.width), b!],
        ]);
      }
      return stretches
        .filter(([a, b]) => b! - a! >= LOOP_LABEL)
        .sort((a, b) => b[1]! - b[0]! - (a[1]! - a[0]!))
        .map(([a, b]) => box((a! + b!) / 2, run.y));
    });
    // Then anywhere along the line, from the middle outwards.
    const whole = runs.flatMap((run) => {
      const steps = Math.max(0, Math.floor((run.width - LOOP_LABEL) / 2 / SLOT));
      return Array.from({ length: 2 * steps + 1 }, (_, index) =>
        box(run.x + run.width / 2 + (index % 2 ? -1 : 1) * Math.ceil(index / 2) * SLOT, run.y),
      );
    });
    const open = (boxes: readonly Box[]) => (one: Box) => !boxes.some((other) => meets(one, other));
    // Crossing another line is better than covering a card or a label.
    const chosen =
      [...alone, ...whole].find(open([...cards, ...placed, ...lines])) ??
      whole.find(open([...cards, ...placed])) ??
      whole[0]!;
    placed.push(chosen);
    return { x: chosen.x, y: chosen.y };
  });
}

export function route(
  list: readonly Spot[],
  links: readonly Link[],
  back: readonly Link[],
): Routes {
  const spots = new Map(list.map((spot) => [spot.id, spot]));
  const columns = Math.max(0, ...list.map((spot) => spot.column)) + 1;
  const sources = new Map(
    list.map((spot) => [
      spot.id,
      links.filter((link) => link.to === spot.id).map((link) => spots.get(link.from)!),
    ]),
  );
  const shifted = new Set<string>();
  const turning: Spot[][] = [];
  for (let column = 0; column < columns; column++) {
    const targets = list.filter(
      (spot) =>
        spot.column === column && sources.get(spot.id)!.some((from) => from.row !== spot.row),
    );
    const found = turns(targets, sources);
    for (const id of found.shifted) shifted.add(id);
    turning.push(found.order);
  }
  const entry = (spot: Spot) => middle(spot) + (shifted.has(spot.id) ? SHIFT : 0);

  const forward = links.flatMap(({ from, to }): Run[] => {
    const source = spots.get(from)!;
    const target = spots.get(to)!;
    return [
      { y: middle(source), from: source.column, to: target.column - 0.5, apart: 10 },
      { y: entry(target), from: target.column - 0.5, to: target.column, apart: 10 },
    ];
  });
  const ways = waysBack(spots, back, forward);

  // What runs vertically in each gap, the one before column 0 and after the last included.
  const slots = Array.from({ length: columns + 1 }, (_, gap): string[] => [
    ...(turning[gap] ?? []).map((spot) => spot.id),
    ...ways.flatMap((way, index) =>
      way.gaps.flatMap((one, part) => (one === gap ? [`${index} ${part}`] : [])),
    ),
  ]);
  const wide = slots.map((inside, gap) =>
    Math.max(gap === 0 || gap === columns ? PAD : GAP, (inside.length + 1) * SLOT),
  );
  const lefts = [wide[0]!];
  for (let column = 1; column < columns; column++) {
    lefts.push(lefts[column - 1]! + CARD.width + wide[column]!);
  }
  const left = (column: number) => lefts[column]!;
  const slot = (gap: number, key: string) => {
    const start = gap === 0 ? 0 : left(gap - 1) + CARD.width;
    return start + (wide[gap]! * (slots[gap]!.indexOf(key) + 1)) / (slots[gap]!.length + 1);
  };

  const edges = links.map(({ from, to }) => {
    const source = spots.get(from)!;
    const target = spots.get(to)!;
    const start: Point = [left(source.column) + CARD.width + 2, middle(source)];
    const end: Point = [left(target.column) - 3, entry(target)];
    const points: Point[] = [start, end];
    if (start[1] !== end[1]) {
      const turn = slot(target.column, to);
      points.splice(1, 0, [turn, start[1]], [turn, end[1]]);
    }
    return { from, to, points };
  });

  const port = ports(ways);
  const lines = ways.map((way, index) => {
    const x = (end: 'from' | 'to') => left(way[end].column) + CARD.width / 2 + port(way, end);
    const points: Point[] = [[x('from'), bottom(way.from) + 2]];
    let at = x('from');
    for (const [part, y] of way.levels.entries()) {
      const gap = way.gaps[part];
      const next = gap === undefined ? x('to') : slot(gap, `${index} ${part}`);
      points.push([at, y], [next, y]);
      at = next;
    }
    points.push([at, bottom(way.to) + 10]);
    return points;
  });
  const cards = list.map((spot) => ({ x: left(spot.column), y: top(spot.row), ...CARD }));
  const placed = labels(lines, cards);
  const loops = ways.map((way, index) => ({
    ...way.link,
    points: lines[index]!,
    label: placed[index]!,
  }));

  return {
    left,
    top,
    edges,
    loops,
    width: left(columns - 1) + CARD.width + wide[columns]!,
    height:
      Math.max(
        0,
        ...list.map((spot) => bottom(spot) + UNDER),
        ...ways.flatMap((way) => way.levels.map((y) => y + LABEL_HEIGHT / 2)),
      ) + PAD,
  };
}

// A line through the points, its corners rounded.
export function path(points: readonly Point[]): string {
  const towards = ([x, y]: Point, [a, b]: Point, by: number): string => {
    const length = Math.hypot(a - x, b - y) || 1;
    return `${x + ((a - x) / length) * by} ${y + ((b - y) / length) * by}`;
  };
  const length = ([x, y]: Point, [a, b]: Point) => Math.hypot(a - x, b - y);
  let line = `M${points[0]![0]} ${points[0]![1]}`;
  for (let index = 1; index < points.length - 1; index++) {
    const [before, corner, after] = [points[index - 1]!, points[index]!, points[index + 1]!];
    const bend = Math.min(8, length(before, corner) / 2, length(corner, after) / 2);
    line += `L${towards(corner, before, bend)}Q${corner[0]} ${corner[1]} ${towards(corner, after, bend)}`;
  }
  const end = points.at(-1)!;
  return `${line}L${end[0]} ${end[1]}`;
}
