import pg from 'pg';

// NUMERIC est renvoyé en chaîne (pas de perte de précision) ; on le garde ainsi
// et les calculs passent par decimal.js.
pg.types.setTypeParser(1700, (v) => v);
// date -> 'AAAA-MM-JJ' (pas de décalage de fuseau horaire)
pg.types.setTypeParser(1082, (v) => v);
// int8 (count, bigserial) -> number (sûr pour nos volumes)
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(connectionString: string): Db {
  return new pg.Pool({ connectionString, max: 10 });
}

/** Exécute fn dans une transaction ; rollback automatique en cas d'erreur. */
export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const res = await fn(client);
    await client.query('COMMIT');
    return res;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
