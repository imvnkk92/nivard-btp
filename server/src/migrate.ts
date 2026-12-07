import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './db.js';
import { withTx } from './db.js';
import { syncDefaultPermissions } from './permissions.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

/**
 * Applique les migrations SQL non encore jouées, dans l'ordre, chacune dans
 * sa transaction. Refuse de continuer si une migration déjà appliquée a été
 * modifiée (empreinte SHA-256 différente).
 */
export async function migrate(db: Db, log: (m: string) => void = () => {}): Promise<string[]> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migration (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  const { rows } = await db.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migration');
  const applied = new Map(rows.map((r) => [r.name, r.checksum]));
  const done: string[] = [];
  for (const f of files) {
    const sql = await readFile(path.join(MIGRATIONS_DIR, f), 'utf8');
    const sum = createHash('sha256').update(sql).digest('hex');
    if (applied.has(f)) {
      if (applied.get(f) !== sum) throw new Error(`La migration ${f} a été modifiée après application. Créez une nouvelle migration.`);
      continue;
    }
    await withTx(db, async (tx) => {
      await tx.query(sql);
      await tx.query('INSERT INTO schema_migration(name, checksum) VALUES ($1,$2)', [f, sum]);
    });
    log(`Migration appliquée : ${f}`);
    done.push(f);
  }
  await syncDefaultPermissions(db);
  return done;
}
