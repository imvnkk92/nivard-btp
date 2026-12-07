import type { Tx } from './db.js';

/**
 * Attribue le prochain numéro d'un type de document pour l'année donnée.
 * DOIT être appelé dans la transaction qui valide le document : le verrou
 * de ligne (UPDATE … RETURNING) sérialise les attributions concurrentes, et
 * un rollback libère le numéro → séquence chronologique, unique et sans trou.
 * Les brouillons n'ont pas de numéro définitif.
 */
export async function nextDocumentNumber(tx: Tx, docType: string, date: Date = new Date()): Promise<string> {
  const year = date.getFullYear();
  const cfg = await tx.query<{ prefix: string; padding: number }>(
    'SELECT prefix, padding FROM document_sequence_config WHERE doc_type = $1',
    [docType],
  );
  if (!cfg.rows[0]) throw new Error(`Type de document inconnu : ${docType}`);
  const { prefix, padding } = cfg.rows[0];
  await tx.query(
    `INSERT INTO document_sequence(doc_type, year, prefix, padding, last_number)
     VALUES ($1,$2,$3,$4,0) ON CONFLICT (doc_type, year) DO NOTHING`,
    [docType, year, prefix, padding],
  );
  const { rows } = await tx.query<{ last_number: number; prefix: string; padding: number }>(
    `UPDATE document_sequence SET last_number = last_number + 1
      WHERE doc_type = $1 AND year = $2 RETURNING last_number, prefix, padding`,
    [docType, year],
  );
  const r = rows[0];
  return `${r.prefix}${year}-${String(r.last_number).padStart(r.padding, '0')}`;
}
