import { PGlite } from '@electric-sql/pglite';
import type { Db, DbClient, QueryResult } from './db.js';

/**
 * PostgreSQL integrado (PGlite) para la edición de escritorio: sin servidor ni instalación.
 * PGlite tiene una sola conexión, así que un cerrojo hace que cada transacción vaya entera, sin mezclarse.
 */
export type PgliteDb = Db & { pg: PGlite; dump(): Promise<Blob> };

export async function createPglite(dataDir?: string, loadDataDir?: Blob): Promise<PgliteDb> {
  const pgl = await PGlite.create({
    dataDir,
    loadDataDir,
    // int8 como texto, igual que el driver pg (JSON no admite BigInt).
    parsers: { 20: (v: string) => v },
  });

  let tail: Promise<void> = Promise.resolve();
  const lock = async (): Promise<() => void> => {
    let release!: () => void;
    const next = new Promise<void>(r => { release = r; });
    const prev = tail;
    tail = prev.then(() => next);
    await prev;
    return release;
  };

  const run = async (sql: string, params?: unknown[]): Promise<QueryResult> => {
    if (!params || params.length === 0) {
      const results = await pgl.exec(sql);
      const last = results.at(-1);
      return { rows: last?.rows ?? [], rowCount: last?.affectedRows ?? last?.rows.length ?? 0 };
    }
    const r = await pgl.query(sql, params);
    return { rows: r.rows as any[], rowCount: r.affectedRows || r.rows.length };
  };

  return {
    pg: pgl,
    async query(sql, params) {
      const release = await lock();
      try { return await run(sql, params); } finally { release(); }
    },
    async connect(): Promise<DbClient> {
      const release = await lock();
      let done = false;
      return { query: run, release: () => { if (!done) { done = true; release(); } } };
    },
    async dump() {
      const release = await lock();
      try { return await pgl.dumpDataDir('gzip'); } finally { release(); }
    },
    async end() { await pgl.close(); },
  };
}
