import { RucherError } from '@rucher/protocol';
import type { DatabaseSync } from 'node:sqlite';
import { Carnet, type CarnetOptions } from './carnet.ts';
import { leftInTerminal } from './detach.ts';
import {
  type Change,
  type Ctx,
  getTurn,
  lastSeq,
  oldestSeq,
  readChanges,
  serverSessionIds,
  type Turn,
} from '@rucher/carnet';
import { sessionWorkspaceName } from '@rucher/carnet';
import { DISK_DOCUMENTS } from './documents.ts';
import { loadWorkspace, type Workspace } from './workspace/workspace.ts';

/** One connection for every workspace: each gets its own Carnet, rebuilt when its workspace.json changes. */
export class CarnetStore {
  readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly machineSize: CarnetOptions['machineSize'];
  private readonly carnets = new Map<string | null, Carnet>();
  // Reads across every workspace.
  private readonly ctx: Ctx;

  constructor(
    readonly db: DatabaseSync,
    options: CarnetOptions = {},
  ) {
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
    this.machineSize = options.machineSize;
    this.ctx = { db, now: this.now, workspace: null, documents: DISK_DOCUMENTS };
  }

  /** A loaded workspace is taken as is; a name is loaded, and refused when it has no workspace. */
  workspace(workspace: string | Workspace | null): Carnet {
    const loaded = typeof workspace === 'string' ? loadWorkspace(workspace, this.env) : workspace;
    const name = loaded?.name ?? null;
    const known = this.carnets.get(name);
    if (known && known.workspace === loaded) return known;
    const carnet = new Carnet(this.db, loaded, {
      env: this.env,
      now: this.now,
      machineSize: this.machineSize,
    });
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

  serverSessionsMidTurn(): string[] {
    return serverSessionIds(this.db).filter((id) => {
      const turn = this.carnetOf(id).turn.get(id);
      return turn === 'working' || turn === 'waiting';
    });
  }

  /**
   * Detaches every session held by a server: at start, the previous one is gone. One it was asked to
   * detach is left to the terminal.
   */
  releaseServerSessions(): string[] {
    const ids = serverSessionIds(this.db);
    for (const id of ids) {
      const { sessions } = this.carnetOf(id);
      let to: ReturnType<typeof leftInTerminal> | undefined;
      try {
        to = sessions.detachAsked(id) ? leftInTerminal(sessions.require(id)) : undefined;
      } catch (error) {
        // No terminal can resume it any more: it stays a server session.
        if (!(error instanceof RucherError)) throw error;
      }
      sessions.detachServer(id, to);
    }
    return ids;
  }

  // A session whose workspace was removed is still released.
  private carnetOf(id: string): Carnet {
    try {
      return this.forSession(id);
    } catch (error) {
      if (error instanceof RucherError && error.code === 'WORKSPACE_NOT_FOUND') {
        return this.workspace(null);
      }
      throw error;
    }
  }

  /** Runs `read` as one consistent read, so what it reads and the feed position agree. */
  read<T>(read: () => T): T {
    if (this.db.isTransaction) return read();
    // Deferred: in WAL it reads one snapshot without taking the write lock.
    this.db.exec('BEGIN');
    try {
      const result = read();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  lastSeq(): number {
    return lastSeq(this.ctx);
  }

  oldestSeq(): number | null {
    return oldestSeq(this.ctx);
  }

  turn(session: string): Turn | null {
    return getTurn(this.ctx, session);
  }

  close(): void {
    this.carnets.clear();
    this.db.close();
  }
}
