import type { Db, Tx } from './db.js';

const SENSITIVE = /pass|pwd|token|secret|iban|bic/i;

/** Retire les valeurs sensibles avant écriture dans le journal. */
export function redact(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(redact);
  if (obj && typeof obj === 'object') {
    return Object.fromEntries(
      Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE.test(k) ? '***' : redact(v)]),
    );
  }
  return obj;
}

export async function audit(
  db: Db | Tx,
  e: { userId?: string | null; action: string; entity?: string; entityId?: string; details?: unknown; ip?: string },
): Promise<void> {
  await db.query(
    'INSERT INTO audit_log(user_id, action, entity, entity_id, details, ip) VALUES ($1,$2,$3,$4,$5,$6)',
    [e.userId ?? null, e.action, e.entity ?? null, e.entityId ?? null, JSON.stringify(redact(e.details ?? {})), e.ip ?? null],
  );
}
