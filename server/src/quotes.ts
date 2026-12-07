/** Service devis : lecture, enregistrement des brouillons, gel, PDF. */
import { z } from 'zod';
import type { Db, Tx } from './db.js';
import { HttpError } from './app.js';
import { computeTotals, type DocLine } from '../../shared/quote.js';
import { numField } from './prices.js';
import { renderQuotePdf } from './pdf/quote.js';
import { loadCompany } from './pdf/base.js';
import { readStoredFile } from './files.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const lineSchema = z.object({
  line_type: z.enum(['section', 'item', 'text']),
  level: z.coerce.number().int().min(1).max(2).default(1),
  code: z.string().trim().max(40).default(''),
  designation: z.string().trim().max(1000).default(''),
  description: z.string().trim().max(5000).default(''),
  unit_code: z.string().max(10).nullable().optional().transform((v) => v || null),
  quantity: numField({ min: 0 }),
  unit_price: numField({ min: 0 }),
  discount_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
  vat_rate: numField({ min: 0, max: 99.99 }),
  is_option: z.boolean().default(false),
  price_item_id: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  unit_cost: numField({ min: 0 }),
  cost_by_kind: z.record(z.string(), z.string()).nullable().optional().transform((v) => v ?? null),
  hours_per_unit: numField({ min: 0 }),
}).superRefine((l, ctx) => {
  if (l.line_type === 'item' && l.quantity === null) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'Quantité obligatoire' });
  if (l.line_type !== 'text' && !l.designation) ctx.addIssue({ code: 'custom', path: ['designation'], message: 'Désignation obligatoire' });
});
export type LineInput = z.infer<typeof lineSchema>;

export const versionSchema = z.object({
  doc_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'),
  validity_days: z.coerce.number().int().min(1).max(365),
  intro_text: z.string().max(5000).default(''),
  payment_terms: z.string().max(3000).default(''),
  conditions: z.string().max(10000).default(''),
  exclusions: z.string().max(10000).default(''),
  observations: z.string().max(10000).default(''),
  delay_text: z.string().max(300).default(''),
  discount_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
  deposit_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
  lines: z.array(lineSchema).max(2000),
});

export const STATUS_SQL = `CASE WHEN v.status = 'envoye' AND v.doc_date + v.validity_days < current_date THEN 'expire' ELSE v.status END`;

export async function loadLines(db: Db | Tx, versionId: string) {
  return (await db.query('SELECT * FROM quote_line WHERE version_id=$1 ORDER BY sort', [versionId])).rows;
}

export function toDocLines(rows: Record<string, unknown>[]): DocLine[] {
  return rows.map((r) => ({ ...r, line_type: r.line_type as DocLine['line_type'], level: Number(r.level ?? 1), is_option: !!r.is_option }) as DocLine);
}

/** Snapshot de chiffrage d'un ouvrage de la bibliothèque pour une ligne de devis. */
export async function libraryLine(db: Db | Tx, itemId: string, template: string) {
  const it = (await db.query('SELECT * FROM price_item WHERE id=$1', [itemId])).rows[0];
  if (!it) throw new HttpError(404, 'Ouvrage introuvable.');
  const comps = (await db.query('SELECT kind, quantity, waste_pct, unit_cost FROM price_component WHERE item_id=$1', [itemId])).rows;
  const s = (await db.query('SELECT default_vat_rate, default_hourly_rate FROM company_settings WHERE id=1')).rows[0];
  const byKind: Record<string, number> = {};
  let hours = 0;
  for (const c of comps) {
    const q = Number(c.quantity) * (1 + Number(c.waste_pct) / 100);
    const pu = c.unit_cost === null ? (c.kind === 'main_oeuvre' ? Number(s.default_hourly_rate) : 0) : Number(c.unit_cost);
    byKind[c.kind] = (byKind[c.kind] ?? 0) + q * pu;
    if (c.kind === 'main_oeuvre') hours += q;
  }
  const ds = Object.values(byKind).reduce((a, b) => a + b, 0);
  const frais = Number(it.calc_prix_revient) - ds;
  if (frais > 0.00001) byKind.frais = frais;
  const price = template === 'marche_public' && it.public_price_ht !== null ? it.public_price_ht : it.calc_prix_vente;
  return {
    line_type: 'item' as const, level: 1, code: it.code, designation: it.designation, description: it.description, unit_code: it.unit_code,
    quantity: '1', unit_price: price, discount_pct: '0', vat_rate: s.default_vat_rate, is_option: false, price_item_id: it.id,
    unit_cost: it.calc_prix_revient,
    cost_by_kind: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, v.toFixed(4)])),
    hours_per_unit: hours.toFixed(4),
    reliability: it.reliability,
  };
}

export async function getVersion(db: Db | Tx, quoteId: string, versionId: string, lock = false) {
  const v = (await db.query(`SELECT * FROM quote_version WHERE id=$1 AND quote_id=$2 ${lock ? 'FOR UPDATE' : ''}`, [versionId, quoteId])).rows[0];
  if (!v) throw new HttpError(404, 'Version introuvable.');
  return v;
}

/** Enregistre un brouillon : remplace les lignes, recalcule et met en cache les totaux. */
export async function saveDraft(tx: Tx, quoteId: string, versionId: string, input: z.infer<typeof versionSchema>, canSeeCosts: boolean) {
  const v = await getVersion(tx, quoteId, versionId, true);
  if (v.frozen_at) throw new HttpError(409, 'Cette version est figée (envoyée ou acceptée). Créez une nouvelle version ou un avenant.');
  const units = new Set(input.lines.map((l) => l.unit_code).filter(Boolean) as string[]);
  if (units.size) {
    const known = new Set((await tx.query('SELECT code FROM unit WHERE code = ANY($1)', [[...units]])).rows.map((r) => r.code));
    const bad = [...units].filter((u) => !known.has(u));
    if (bad.length) throw new HttpError(400, `Unité inconnue : ${bad.join(', ')}`);
  }
  // Sans droit sur les coûts : on reprend les déboursés figés existants (même ouvrage), jamais ceux envoyés par le navigateur
  let previous = new Map<string, Record<string, unknown>>();
  if (!canSeeCosts) previous = new Map((await loadLines(tx, versionId)).filter((l) => l.price_item_id).map((l) => [l.price_item_id, l]));
  const lines = await Promise.all(input.lines.map(async (l) => {
    if (canSeeCosts || !l.price_item_id) return canSeeCosts ? l : { ...l, unit_cost: null, cost_by_kind: null, hours_per_unit: null };
    const p = previous.get(l.price_item_id);
    if (p) return { ...l, unit_cost: p.unit_cost as string, cost_by_kind: p.cost_by_kind as Record<string, string>, hours_per_unit: p.hours_per_unit as string };
    const snap = await libraryLine(tx, l.price_item_id, 'professionnel');
    return { ...l, unit_cost: snap.unit_cost, cost_by_kind: snap.cost_by_kind, hours_per_unit: snap.hours_per_unit };
  }));
  let totals;
  try { totals = computeTotals(lines as DocLine[], { discount_pct: input.discount_pct, deposit_pct: input.deposit_pct }); } catch (e) { throw new HttpError(400, (e as Error).message); }
  await tx.query('DELETE FROM quote_line WHERE version_id=$1', [versionId]);
  for (const [i, l] of lines.entries()) {
    await tx.query(
      `INSERT INTO quote_line(version_id, sort, line_type, level, code, designation, description, unit_code, quantity, unit_price, discount_pct, vat_rate, is_option,
                              price_item_id, unit_cost, cost_by_kind, hours_per_unit, amount_ht)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [versionId, i, l.line_type, l.level, l.code, l.designation, l.description, l.line_type === 'item' ? l.unit_code : null,
        l.line_type === 'item' ? l.quantity : null, l.line_type === 'item' ? l.unit_price : null, l.discount_pct, l.line_type === 'item' ? l.vat_rate : null,
        l.line_type === 'item' && l.is_option, l.price_item_id, l.unit_cost, l.cost_by_kind ? JSON.stringify(l.cost_by_kind) : null, l.hours_per_unit,
        totals.line_amounts[i]],
    );
  }
  await tx.query(
    `UPDATE quote_version SET doc_date=$2, validity_days=$3, intro_text=$4, payment_terms=$5, conditions=$6, exclusions=$7, observations=$8, delay_text=$9,
            discount_pct=$10, deposit_pct=$11, total_ht=$12, total_vat=$13, total_ttc=$14, total_cost=$15, options_ht=$16, vat_breakdown=$17, updated_at=now()
      WHERE id=$1`,
    [versionId, input.doc_date, input.validity_days, input.intro_text, input.payment_terms, input.conditions, input.exclusions, input.observations, input.delay_text,
      input.discount_pct, input.deposit_pct, totals.total_ht, totals.total_vat, totals.total_ttc, totals.total_cost, totals.options_ht, JSON.stringify(totals.vat)],
  );
  await tx.query('UPDATE quote SET updated_at=now() WHERE id=$1', [quoteId]);
  return totals;
}

/** Copie lignes + conditions d'une version vers une nouvelle version brouillon. */
export async function copyVersion(tx: Tx, fromId: string, toQuoteId: string, version: number, userId: string, kind: 'devis' | 'avenant' = 'devis', withLines = true) {
  const f = (await tx.query('SELECT * FROM quote_version WHERE id=$1', [fromId])).rows[0];
  const nv = (await tx.query(
    `INSERT INTO quote_version(quote_id, version, kind, doc_date, validity_days, intro_text, payment_terms, conditions, exclusions, observations, delay_text, discount_pct, deposit_pct, created_by)
     VALUES ($1,$2,$3,current_date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [toQuoteId, version, kind, f.validity_days, kind === 'avenant' ? '' : f.intro_text, f.payment_terms, f.conditions, f.exclusions, f.observations, f.delay_text,
      kind === 'avenant' ? 0 : f.discount_pct, kind === 'avenant' ? 0 : f.deposit_pct, userId])).rows[0];
  if (withLines) {
    await tx.query(
      `INSERT INTO quote_line(version_id, sort, line_type, level, code, designation, description, unit_code, quantity, unit_price, discount_pct, vat_rate, is_option,
                              price_item_id, unit_cost, cost_by_kind, hours_per_unit, amount_ht)
       SELECT $2, sort, line_type, level, code, designation, description, unit_code, quantity, unit_price, discount_pct, vat_rate, is_option,
              price_item_id, unit_cost, cost_by_kind, hours_per_unit, amount_ht FROM quote_line WHERE version_id=$1`, [fromId, nv.id]);
    await tx.query(`UPDATE quote_version SET total_ht=$2, total_vat=$3, total_ttc=$4, total_cost=$5, options_ht=$6, vat_breakdown=$7 WHERE id=$1`,
      [nv.id, f.total_ht, f.total_vat, f.total_ttc, f.total_cost, f.options_ht, JSON.stringify(f.vat_breakdown)]);
  }
  return nv;
}

export async function pdfData(db: Db | Tx, storageDir: string, quoteId: string, versionId: string) {
  const { company, logo } = await loadCompany(db as Db, storageDir);
  const quote = (await db.query('SELECT * FROM quote WHERE id=$1', [quoteId])).rows[0];
  const version = await getVersion(db, quoteId, versionId);
  const lines = await loadLines(db, versionId);
  const client = (await db.query('SELECT * FROM client WHERE id=$1', [quote.client_id])).rows[0];
  const vatNotes = (await db.query('SELECT rate, legal_note FROM vat_rate')).rows;
  const signature = version.signature_file_id ? (await readStoredFile(db as Db, storageDir, version.signature_file_id))?.buffer ?? null : null;
  return { company, logo, quote, version, lines: toDocLines(lines), client, vatNotes, signature };
}

export async function renderVersionPdf(db: Db | Tx, storageDir: string, quoteId: string, versionId: string, final = false): Promise<Buffer> {
  const d = await pdfData(db, storageDir, quoteId, versionId);
  return renderQuotePdf({ ...d, quote: d.quote, version: d.version, draft: !final && !d.version.frozen_at });
}

/** Archive un PDF généré (stockage non modifiable, référencé par son empreinte). */
export async function archivePdf(tx: Tx, storageDir: string, buffer: Buffer, name: string, userId: string): Promise<string> {
  const key = `${randomUUID()}.pdf`;
  const dir = path.resolve(storageDir, 'files');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, key), buffer, { flag: 'wx', mode: 0o440 });
  const sha = createHash('sha256').update(buffer).digest('hex');
  return (await tx.query(
    `INSERT INTO stored_file(original_name, storage_key, mime_type, size_bytes, sha256, category, uploaded_by) VALUES ($1,$2,'application/pdf',$3,$4,'pdf_genere',$5) RETURNING id`,
    [name, key, buffer.length, sha, userId])).rows[0].id;
}

export async function event(tx: Db | Tx, quoteId: string, versionId: string | null, userId: string | null, ev: string, details: unknown = {}) {
  await tx.query('INSERT INTO quote_event(quote_id, version_id, user_id, event, details) VALUES ($1,$2,$3,$4,$5)', [quoteId, versionId, userId, ev, JSON.stringify(details)]);
}
