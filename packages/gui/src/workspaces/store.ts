import { computed, reactive, watch } from 'vue';
import type { Desk, Target } from '../desk/store.ts';
import { treeOf } from '../tree/tree.ts';

const KEY = 'rucher.gui.workspaces';

interface Saved {
  open: string[];
  active: string | null;
  selected: Record<string, Target>;
}

function readSaved(storage: Pick<Storage, 'getItem'> | undefined): Saved | null {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? 'null') as Partial<Saved> | null;
    if (!raw || !Array.isArray(raw.open)) return null;
    const open = [...new Set(raw.open.filter((name) => typeof name === 'string'))];
    const active = typeof raw.active === 'string' && open.includes(raw.active) ? raw.active : null;
    const selected: Record<string, Target> = {};
    for (const [name, target] of Object.entries(raw.selected ?? {})) {
      if (target && typeof target.session === 'string') {
        selected[name] = {
          session: target.session,
          agent: typeof target.agent === 'string' ? target.agent : null,
        };
      }
    }
    return { open, active: active ?? open[0] ?? null, selected };
  } catch {
    return null;
  }
}

// Which workspaces are open as tabs, which one is in view and what each last selected, kept from
// one opening to the next. Closing a tab only hides the workspace.
export function createWorkspaces(
  desk: Pick<Desk, 'state' | 'request' | 'select'>,
  storage: Storage | undefined = globalThis.localStorage,
) {
  const saved = readSaved(storage);
  const state = reactive<Saved & { listed: string[]; loaded: boolean }>({
    open: saved?.open ?? [],
    active: saved?.active ?? null,
    selected: saved?.selected ?? {},
    listed: [],
    loaded: false,
  });
  let seeded = saved !== null;

  const known = computed(() => {
    const names = [...state.listed];
    const seen = [
      ...(desk.state.snapshot?.workspaces ?? []).map((view) => view.workspace),
      ...desk.state.sessions.map((session) => session.workspace),
    ];
    for (const name of seen) if (name && !names.includes(name)) names.push(name);
    return names;
  });

  function open(name: string): void {
    if (!state.open.includes(name)) state.open.push(name);
    state.active ??= name;
  }

  function activate(name: string): void {
    if (state.open.includes(name)) state.active = name;
  }

  // The next or previous open tab, wrapping around.
  function cycle(step: 1 | -1): void {
    const count = state.open.length;
    if (count < 2) return;
    const index = state.active ? state.open.indexOf(state.active) : -1;
    state.active = state.open[(index + step + count) % count]!;
  }

  function close(name: string): void {
    const index = state.open.indexOf(name);
    if (index < 0) return;
    state.open.splice(index, 1);
    if (state.active === name) state.active = state.open[index] ?? state.open[index - 1] ?? null;
  }

  function workspaceOf(session: string): string | undefined {
    return treeOf(desk.state).find((item) => item.sessions.some((entry) => entry.id === session))
      ?.name;
  }

  function remember(name: string, target: Target): void {
    state.selected[name] = { session: target.session, agent: target.agent };
  }

  // resume: false only shows the session, as a dormant one found by search, without bringing it back.
  function reveal(target: Target, resume = true): void {
    const name = workspaceOf(target.session);
    if (name) {
      open(name);
      state.active = name;
      remember(name, target);
    }
    if (resume) desk.select(target);
    else desk.state.selected = { session: target.session, agent: target.agent };
  }

  function badge(name: string): number {
    const view = desk.state.snapshot?.workspaces.find((item) => item.workspace === name);
    if (!view) return 0;
    const ids = new Set(view.sessions.map((session) => session.id));
    const permissions = (desk.state.snapshot?.runners ?? [])
      .filter((runner) => ids.has(runner.session))
      .reduce((total, runner) => total + runner.permissions.length, 0);
    return (
      view.sessions.reduce((total, session) => total + session.waiting.length, 0) + permissions
    );
  }

  // A dormant or archived session is outside the tree unless selected: it belongs to the active tab
  // when the sessions list says so, or when nothing knows it.
  function inView(name: string, session: string): boolean {
    if (treeOf(desk.state).some((item) => item.sessions.some((entry) => entry.id === session))) {
      return workspaceOf(session) === name;
    }
    const listed = desk.state.sessions.find((entry) => entry.id === session);
    return listed ? listed.workspace === name : true;
  }

  // The chat never shows a workspace other than the active tab. It assigns the selection instead
  // of selecting, which would resume a session without a user gesture.
  function follow(): void {
    const name = state.active;
    if (!name) return;
    const sessions = treeOf(desk.state).find((item) => item.name === name)?.sessions ?? [];
    const selected = desk.state.selected;
    if (selected && inView(name, selected.session)) return;
    const remembered = state.selected[name];
    if (remembered && sessions.some((session) => session.id === remembered.session)) {
      desk.state.selected = { session: remembered.session, agent: remembered.agent };
      return;
    }
    const shown = sessions.filter((session) => session.age === 'recent' || session.age === 'past');
    const first = shown.find((session) => session.activity !== 'idle') ?? shown[0];
    if (first) desk.state.selected = { session: first.id, agent: null };
    else if (selected) desk.state.selected = null;
  }

  let running: Promise<void> | null = null;
  let again = false;

  // Calls made while a listing is pending share it and trigger one more listing after it, so an
  // older answer never overwrites a newer one.
  function refresh(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        const { workspaces } = await desk.request('workspace.list', {});
        state.listed = workspaces.map((item) => item.name);
        state.loaded = true;
      } while (again);
    })().finally(() => {
      running = null;
    });
    return running;
  }

  // The first run has no tab: it opens the workspace of the first session, else the first known.
  function reconcile(): void {
    if (!state.loaded) return;
    for (const name of state.open.filter((item) => !known.value.includes(item))) close(name);
    for (const name of Object.keys(state.selected)) {
      if (!known.value.includes(name)) delete state.selected[name];
    }
    if (!seeded) {
      const first = desk.state.sessions[0]?.workspace ?? known.value[0];
      if (first) {
        seeded = true;
        open(first);
        state.active = first;
      }
    }
  }

  watch(
    () => desk.state.connection,
    (connection) => {
      if (connection === 'open') void refresh().catch(() => {});
    },
    { immediate: true },
  );
  watch(
    () =>
      (desk.state.snapshot?.workspaces ?? [])
        .map((view) => view.workspace)
        .sort((a, b) => String(a).localeCompare(String(b)))
        .join('\n'),
    () => {
      if (state.loaded) void refresh().catch(() => {});
    },
  );
  watch([known, () => state.loaded, () => desk.state.sessions], reconcile, { immediate: true });
  watch(
    [() => state.active, () => treeOf(desk.state).map((item) => item.sessions.length)],
    follow,
    { immediate: true },
  );
  watch(
    () => desk.state.selected,
    (selected) => {
      if (!selected || !state.active) return;
      if (inView(state.active, selected.session)) remember(state.active, selected);
    },
    { immediate: true },
  );
  watch(
    () => ({ open: state.open, active: state.active, selected: state.selected }),
    (value) => storage?.setItem(KEY, JSON.stringify(value)),
    { deep: true },
  );

  return {
    state,
    known,
    opened: computed(() => state.open),
    active: computed(() => state.active),
    selection: (name: string): Target | null => state.selected[name] ?? null,
    open,
    close,
    activate,
    cycle,
    remember,
    reveal,
    badge,
    refresh,
  };
}

export type Workspaces = ReturnType<typeof createWorkspaces>;
