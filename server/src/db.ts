import pg from 'pg';

export interface QueryResult { rows: any[]; rowCount: number | null }
export interface Queryable { query(sql: string, params?: unknown[]): Promise<QueryResult> }
export interface DbClient extends Queryable { release(): void }
/** Lo que DocuOrd necesita de una base de datos: un pg.Pool (nube) o PGlite (escritorio). */
export interface Db extends Queryable {
  connect(): Promise<DbClient>;
  end(): Promise<void>;
}

export function createPool(connectionString: string): Db {
  return new pg.Pool({ connectionString, max: 10 }) as unknown as Db;
}

export async function tx<T>(db: Db, fn: (c: DbClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
