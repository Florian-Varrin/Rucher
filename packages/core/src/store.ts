import { RucherError } from '@rucher/protocol';
import type { DatabaseSync } from 'node:sqlite';
import { Carnet, type CarnetOptions } from './carnet.ts';
import { type Change, readChanges } from '@rucher/carnet';
import { sessionWorkspaceName } from '@rucher/carnet';
import { loadWorkspace, type Workspace } from './workspace/workspace.ts';

/** One connection for every workspace: each gets its own Carnet, rebuilt when its workspace.json changes. */
export class CarnetStore {
  readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly carnets = new Map<string | null, Carnet>();

  constructor(
    readonly db: DatabaseSync,
    options: CarnetOptions = {},
  ) {
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
  }

  /** A loaded workspace is taken as is; a name is loaded, and refused when it has no workspace. */
  workspace(workspace: string | Workspace | null): Carnet {
    const loaded = typeof workspace === 'string' ? loadWorkspace(workspace, this.env) : workspace;
    const name = loaded?.name ?? null;
    const known = this.carnets.get(name);
    if (known && known.workspace === loaded) return known;
    const carnet = new Carnet(this.db, loaded, { env: this.env, now: this.now });
    this.carnets.set(name, carnet);
    return carnet;
  }

  forSession(id: string): Carnet {
    const name = sessionWorkspaceName(this.db, id);
    if (name === undefined) throw new RucherError('SESSION_NOT_FOUND', `Unknown session ${id}`);
    return this.workspace(name);
  }

  /** Every workspace's changes, in seq order. */
  changesSince(seq: number, limit?: number): Change[] {
    return readChanges(this.db, null, seq, limit);
  }

  close(): void {
    this.carnets.clear();
    this.db.close();
  }
}
