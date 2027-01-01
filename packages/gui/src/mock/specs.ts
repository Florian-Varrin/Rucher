import {
  RucherError,
  type SpecFolderView,
  type SpecGroup,
  type SpecGroupLine,
  type SpecHolder,
  type SpecLineAction,
  type SpecPlace,
} from '@rucher/protocol';

const FIRST: SpecFolderView = {
  level: 'workspace',
  holders: [{ level: 'workspace' }],
  path: '/home/dev/src/shop-api/specs',
  indexFile: 'rucher-index.yaml',
  revision: '45',
  entries: [
    { id: 'overview', path: 'overview.md', description: 'Framing of the shop' },
    { id: 'checkout', path: 'checkout.md', description: 'Checkout in the web shop' },
  ],
  changed: [
    {
      ref: 'checkout#9.2',
      entry: 'checkout',
      change: 'modified',
      readers: [
        {
          session: 'shop-cache',
          agent: 'cache',
          job: 'cache layer',
          revision: '44',
          readAt: '2026-12-20T09:00:00.000Z',
        },
      ],
    },
  ],
  outdated: ['checkout'],
  unlisted: ['draft.md'],
  problems: [],
  regen: { folder: '/home/dev/src/shop-api/specs', entries: ['checkout'] },
};

interface Detached {
  path: string;
  place: SpecPlace;
  removed: boolean;
}

const same = (one: SpecHolder) => (other: SpecHolder) =>
  one.level === other.level && one.session === other.session && one.agent === other.agent;

const parts = (path: string) => path.split('/').filter(Boolean);

export function mockSpecs(
  sessionName: (session: string) => string,
  changed: (session: string | null) => void,
) {
  const folders = [structuredClone(FIRST)];
  const detached: Detached[] = [];

  function notify(...holders: (SpecHolder | undefined)[]): void {
    for (const session of new Set(holders.flatMap((holder) => holder?.session ?? []))) {
      queueMicrotask(() => changed(session));
    }
    // A workspace's folder is told of no session.
    if (holders.some((holder) => holder?.level === 'workspace')) {
      queueMicrotask(() => changed(null));
    }
  }

  const undetach = (path: string) => {
    const at = detached.findIndex((row) => row.path === path);
    if (at >= 0) detached.splice(at, 1);
  };

  function move(path: string, from?: SpecHolder, to?: SpecHolder): void {
    let folder = folders.find((item) => item.path === path);
    if (to) {
      if (!folder) {
        folder = { ...structuredClone(FIRST), path, level: to.level, holders: [] };
        folders.push(folder);
      }
      if (!folder.holders.some(same(to))) folder.holders.push(to);
      undetach(path);
    }
    if (folder && from && !(to && same(from)(to))) {
      folder.holders = folder.holders.filter((holder) => !same(from)(holder));
    }
    if (folder?.holders.length === 0) folders.splice(folders.indexOf(folder), 1);
    else if (folder) folder.level = folder.holders[0]!.level;
    notify(from, to);
  }

  function placeOf(holder: SpecHolder): SpecPlace {
    return holder.session ? { ...holder, sessionName: sessionName(holder.session) } : { ...holder };
  }

  function name(path: string): string {
    const [last, parent] = parts(path).reverse();
    const shared = [...folders, ...detached].some(
      (other) => other.path !== path && parts(other.path).at(-1) === last,
    );
    return shared && parent ? `${parent}/${last}` : (last ?? path);
  }

  function actions(folder: SpecFolderView, place: SpecHolder, session?: string): SpecLineAction[] {
    const on = (level: SpecHolder['level']) =>
      folder.holders.some(
        (holder) => holder.level === level && (level === 'workspace' || holder.session === session),
      );
    return [
      ...(session && !on('session') ? (['moveToSession'] as const) : []),
      ...(place.level !== 'workspace' && !on('workspace') ? (['moveToWorkspace'] as const) : []),
      'detach',
    ];
  }

  function groups(session?: string): SpecGroup[] {
    const attached = folders.flatMap((folder) =>
      folder.holders.map((holder): SpecGroupLine => ({
        folder: folder.path,
        indexFile: folder.indexFile,
        name: name(folder.path),
        place: placeOf(holder),
        actions: actions(folder, holder, session),
        entries: folder.entries,
      })),
    );
    const gone = detached
      .filter((row) => !row.removed && !folders.some((folder) => folder.path === row.path))
      .map((row): SpecGroupLine => ({
        folder: row.path,
        indexFile: FIRST.indexFile,
        name: name(row.path),
        place: row.place,
        actions: ['reattach', 'remove'],
        was: row.place.sessionName ?? row.place.level,
        entries: FIRST.entries,
      }));
    const held = (level: 'workspace' | 'others') =>
      attached.filter(({ place }) =>
        level === 'workspace'
          ? place.level === 'workspace'
          : place.level !== 'workspace' && place.session !== session,
      );
    return [
      ...(session
        ? [
            {
              id: 'session' as const,
              lines: attached.filter(({ place }) => place.session === session),
            },
          ]
        : []),
      { id: 'workspace', lines: held('workspace') },
      { id: 'sessions', lines: held('others') },
      { id: 'detached', lines: gone },
    ];
  }

  function refuse(path: string, confirm: unknown): void {
    if (confirm || path !== FIRST.path) return;
    throw new RucherError('SPEC_IN_USE', 'Running agents would lose this spec: cache', undefined, {
      agents: ['cache'],
    });
  }

  return (method: string, params: Record<string, unknown>): unknown => {
    const { folder, session, holder, from, to, confirm } = params as {
      folder: string;
      session?: string;
      holder?: SpecHolder;
      from?: SpecHolder;
      to?: SpecHolder;
      confirm?: boolean;
    };
    const row = detached.find((item) => item.path === folder);
    switch (method) {
      case 'spec.list':
        return structuredClone({ folders, groups: groups(session) });
      case 'spec.summary': {
        const all = groups(session);
        const gone = all.find((group) => group.id === 'detached')!.lines;
        return {
          attachedHere: all.find((group) => group.id === 'session')?.lines.length ?? 0,
          fromWorkspace: all.find((group) => group.id === 'workspace')!.lines.length,
          detachedFromHere: gone.filter((line) => !session || line.place.session === session)
            .length,
        };
      }
      case 'spec.attach':
      case 'spec.undetach':
        move(folder, undefined, holder);
        break;
      case 'spec.detach':
        refuse(folder, confirm);
        undetach(folder);
        detached.push({ path: folder, place: placeOf(holder!), removed: false });
        move(folder, holder);
        break;
      case 'spec.move':
        refuse(folder, confirm);
        move(folder, from, to);
        break;
      case 'spec.reattach': {
        const place = row?.place ?? { level: 'workspace' as const };
        const { sessionName: _, ...back } = place;
        move(folder, undefined, back);
        return { folder, place };
      }
      case 'spec.forget':
      case 'spec.restore':
        if (row) row.removed = method === 'spec.forget';
        notify({ level: 'workspace' });
        break;
    }
    return { folder };
  };
}
