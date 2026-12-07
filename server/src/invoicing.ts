/**
 * Facturation : acomptes, situations, factures, avoirs.
 * Règles :
 *  - numéro attribué à la validation (série chronologique F, avoirs AV) ;
 *  - une facture validée est inaltérable (déclencheur en base) : correction par avoir ;
 *  - l'acompte est ventilé par taux de TVA du devis ; il est déduit (HT + TVA) des
 *    situations / factures suivantes au prorata de l'avancement cumulé ;
 *  - la retenue de garantie (≤ 5 %) s'applique au TTC et réduit le net à payer.
 */
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import type { Db, Tx } from './db.js';
import { HttpError } from './app.js';
import { computeInvoiceTotals, type DocLine } from '../../shared/quote.js';
import { numField } from './prices.js';
import { nextDocumentNumber } from './sequences.js';
import { archivePdf } from './quotes.js';
import { renderInvoicePdf } from './pdf/invoice.js';
import { loadCompany } from './pdf/base.js';

export const invLineSchema = z.object({
  line_type: z.enum(['section', 'item', 'text']),
  level: z.coerce.number().int().min(1).max(2).default(1),
  designation: z.string().trim().max(1000).default(''),
  description: z.string().trim().max(5000).default(''),
  unit_code: z.string().max(10).nullable().optional().transform((v) => v || null),
  quantity: numField(),
  unit_price: numField({ min: 0 }),
  discount_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
  vat_rate: numField({ min: 0, max: 99.99 }),
  quote_line_id: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  is_deduction: z.boolean().default(false),
}).superRefine((l, ctx) => {
  if (l.line_type === 'item') {
    if (l.quantity === null) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'Quantité obligatoire' });
    if (l.unit_price === null) ctx.addIssue({ code: 'custom', path: ['unit_price'], message: 'Prix obligatoire' });
    if (l.vat_rate === null) ctx.addIssue({ code: 'custom', path: ['vat_rate'], message: 'Taux de TVA obligatoire' });
  }
});
export type InvLine = z.infer<typeof invLineSchema>;

export const invDraftSchema = z.object({
  title: z.string().trim().max(300).default(''),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'),
  payment_terms: z.string().max(3000).default(''),
  notes: z.string().max(5000).default(''),
  discount_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
  retention_pct: numField({ min: 0, max: 5 }).transform((v) => v ?? '0'),
  lines: z.array(invLineSchema).max(2000),
}).refine((d) => d.due_date >= d.issue_date, { message: 'L\'échéance doit suivre la date de facture', path: ['due_date'] });

const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export const invoiceTotals = (lines: DocLine[], discountPct: string | number, retentionPct: string | number) => computeInvoiceTotals(lines, discountPct, retentionPct);

export async function loadInvLines(db: Db | Tx, id: string) {
  return (await db.query('SELECT * FROM invoice_line WHERE invoice_id=$1 ORDER BY sort', [id])).rows;
}
export const asDocLines = (rows: Record<string, unknown>[]) => rows.map((r) => ({ ...r, level: Number(r.level ?? 1), is_option: false }) as DocLine);

export async function getInvoice(db: Db | Tx, id: string, lock = false) {
  const i = (await db.query(`SELECT * FROM invoice WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!i) throw new HttpError(404, 'Facture introuvable.');
  return i;
}

export async function writeLines(tx: Tx, invoiceId: string, lines: InvLine[], discountPct: string, retentionPct: string) {
  const t = invoiceTotals(lines as DocLine[], discountPct, retentionPct);
  await tx.query('DELETE FROM invoice_line WHERE invoice_id=$1', [invoiceId]);
  for (const [i, l] of lines.entries()) {
    await tx.query(
      `INSERT INTO invoice_line(invoice_id, sort, line_type, level, designation, description, unit_code, quantity, unit_price, discount_pct, vat_rate, amount_ht, quote_line_id, is_deduction)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [invoiceId, i, l.line_type, l.level, l.designation, l.description, l.line_type === 'item' ? l.unit_code : null, l.line_type === 'item' ? l.quantity : null,
        l.line_type === 'item' ? l.unit_price : null, l.discount_pct, l.line_type === 'item' ? l.vat_rate : null, t.line_amounts[i], l.quote_line_id, l.is_deduction],
    );
  }
  await tx.query(`UPDATE invoice SET discount_pct=$2, retention_pct=$3, total_ht=$4, total_vat=$5, total_ttc=$6, vat_breakdown=$7, retention_amount=$8, net_to_pay=$9, updated_at=now() WHERE id=$1`,
    [invoiceId, discountPct, retentionPct, t.total_ht, t.total_vat, t.total_ttc, JSON.stringify(t.vat), t.retention_amount, t.net_to_pay]);
  return t;
}

export async function createDraft(tx: Tx, h: { type: 'acompte' | 'situation' | 'facture' | 'avoir'; client_id: string; site_id?: string | null; quote_id?: string | null; credited_invoice_id?: string | null; title: string; retention_pct?: string }, userId: string) {
  const s = (await tx.query('SELECT payment_terms FROM company_settings WHERE id=1')).rows[0];
  const c = (await tx.query('SELECT payment_terms FROM client WHERE id=$1', [h.client_id])).rows[0];
  if (!c) throw new HttpError(400, 'Client introuvable.');
  return (await tx.query(
    `INSERT INTO invoice(type, client_id, site_id, quote_id, credited_invoice_id, title, payment_terms, retention_pct, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [h.type, h.client_id, h.site_id ?? null, h.quote_id ?? null, h.credited_invoice_id ?? null, h.title, c.payment_terms || s.payment_terms, h.retention_pct ?? '0', userId])).rows[0];
}

/** Version acceptée du devis + avenants acceptés (lignes chiffrées hors options). */
export async function contractLines(db: Db | Tx, quoteId: string) {
  return (await db.query(
    `SELECT l.*, v.kind, v.amendment_number FROM quote_line l JOIN quote_version v ON v.id=l.version_id
      WHERE v.quote_id=$1 AND v.status='accepte' AND l.line_type='item' AND NOT l.is_option ORDER BY v.version, l.sort`, [quoteId])).rows;
}

export async function acceptedVersion(db: Db | Tx, quoteId: string) {
  const v = (await db.query(`SELECT * FROM quote_version WHERE quote_id=$1 AND kind='devis' AND status='accepte'`, [quoteId])).rows[0];
  if (!v) throw new HttpError(409, 'Le devis doit être accepté.');
  return v;
}

/** Acompte : ventilé par taux de TVA du devis accepté. */
export async function depositLines(db: Db | Tx, quoteId: string, pct: string): Promise<InvLine[]> {
  const v = await acceptedVersion(db, quoteId);
  const q = (await db.query('SELECT number FROM quote WHERE id=$1', [quoteId])).rows[0];
  const vats = (v.vat_breakdown as { rate: string; base_ht: string }[]);
  if (!vats.length) throw new HttpError(400, 'Devis sans montant.');
  return vats.map((x) => ({
    line_type: 'item', level: 1, designation: `Acompte de ${new Decimal(pct).toString().replace('.', ',')} % sur devis ${q.number}${vats.length > 1 ? ` – travaux à TVA ${new Decimal(x.rate).toString().replace('.', ',')} %` : ''}`,
    description: `Base HT du devis à ce taux : ${new Decimal(x.base_ht).toFixed(2).replace('.', ',')} €`, unit_code: 'ft', quantity: '1',
    unit_price: r2(new Decimal(x.base_ht).mul(pct).div(100)).toFixed(2), discount_pct: '0', vat_rate: x.rate, quote_line_id: null, is_deduction: false,
  }));
}

/**
 * Déduction des acomptes au prorata de l'avancement cumulé (ratio 0..1).
 * cible cumulée par taux = arrondi(acomptes HT du taux × ratio) ; on déduit la cible moins ce qui a déjà été déduit.
 */
export async function depositDeductionLines(tx: Tx, quoteId: string, ratio: Decimal, excludeInvoiceId?: string): Promise<InvLine[]> {
  const deposits = (await tx.query(
    `SELECT l.vat_rate, sum(l.amount_ht) ht, string_agg(DISTINCT i.number, ', ') nums FROM invoice i JOIN invoice_line l ON l.invoice_id=i.id
      WHERE i.quote_id=$1 AND i.type='acompte' AND i.status='emise' AND l.line_type='item' GROUP BY l.vat_rate`, [quoteId])).rows;
  // Avoirs émis sur acomptes : réduisent la base déductible
  const credited = Object.fromEntries((await tx.query(
    `SELECT l.vat_rate, sum(l.amount_ht) ht FROM invoice a JOIN invoice o ON o.id=a.credited_invoice_id JOIN invoice_line l ON l.invoice_id=a.id
      WHERE o.quote_id=$1 AND o.type='acompte' AND a.status='emise' AND l.line_type='item' GROUP BY l.vat_rate`, [quoteId])).rows.map((r) => [r.vat_rate, new Decimal(r.ht)]));
  const done = Object.fromEntries((await tx.query(
    `SELECT l.vat_rate, sum(CASE WHEN i.type='avoir' THEN l.amount_ht ELSE -l.amount_ht END) ht FROM invoice i JOIN invoice_line l ON l.invoice_id=i.id
      WHERE i.quote_id=$1 AND i.type IN ('situation','facture','avoir') AND i.id IS DISTINCT FROM $2 AND i.status='emise' AND l.is_deduction GROUP BY l.vat_rate`,
    [quoteId, excludeInvoiceId ?? null])).rows.map((r) => [r.vat_rate, new Decimal(r.ht)]));
  const out: InvLine[] = [];
  for (const d of deposits) {
    const base = new Decimal(d.ht).minus(credited[d.vat_rate] ?? 0);
    const target = r2(base.mul(Decimal.min(ratio, 1)));
    const amount = target.minus(done[d.vat_rate] ?? 0);
    if (amount.lte(0)) continue;
    out.push({
      line_type: 'item', level: 1, designation: `Déduction acompte${deposits.length > 1 ? ` (TVA ${new Decimal(d.vat_rate).toString().replace('.', ',')} %)` : ''} – facture ${d.nums}`,
      description: '', unit_code: 'ft', quantity: '-1', unit_price: amount.toFixed(2), discount_pct: '0', vat_rate: d.vat_rate, quote_line_id: null, is_deduction: true,
    });
  }
  return out;
}

/** Validation : numéro, mentions figées, PDF archivé — en une seule mise à jour. */
export async function validateInvoice(tx: Tx, storageDir: string, id: string, userId: string) {
  const inv = await getInvoice(tx, id, true);
  if (inv.status !== 'brouillon') throw new HttpError(409, 'Facture déjà validée.');
  const lines = await loadInvLines(tx, id);
  if (!lines.some((l) => l.line_type === 'item')) throw new HttpError(400, 'La facture ne contient aucune ligne.');
  if (new Decimal(inv.total_ttc).lte(0) && inv.type !== 'avoir') throw new HttpError(400, 'Montant nul ou négatif : établissez un avoir.');
  if (inv.type === 'avoir') {
    const orig = await getInvoice(tx, inv.credited_invoice_id);
    const already = (await tx.query(`SELECT COALESCE(sum(total_ttc),0) s FROM invoice WHERE credited_invoice_id=$1 AND type='avoir' AND status='emise'`, [orig.id])).rows[0].s;
    if (new Decimal(already).plus(inv.total_ttc).gt(orig.total_ttc)) throw new HttpError(400, `Le total des avoirs dépasserait la facture ${orig.number} (${orig.total_ttc} € TTC).`);
    if (new Decimal(inv.total_ttc).lte(0)) throw new HttpError(400, 'Montant de l\'avoir nul.');
  }
  if (inv.quote_id && lines.some((l) => l.is_deduction)) {
    // Contrôle anti double déduction : déductions émises + celles-ci ≤ acomptes émis (par taux)
    const chk = (await tx.query(
      `WITH dep AS (SELECT l.vat_rate, sum(l.amount_ht) ht FROM invoice i JOIN invoice_line l ON l.invoice_id=i.id WHERE i.quote_id=$1 AND i.type='acompte' AND i.status='emise' AND l.line_type='item' GROUP BY 1),
            ded AS (SELECT l.vat_rate, sum(CASE WHEN i.type='avoir' THEN l.amount_ht ELSE -l.amount_ht END) ht FROM invoice i JOIN invoice_line l ON l.invoice_id=i.id WHERE i.quote_id=$1 AND (i.status='emise' OR i.id=$2) AND l.is_deduction GROUP BY 1)
       SELECT ded.vat_rate FROM ded LEFT JOIN dep ON dep.vat_rate=ded.vat_rate WHERE ded.ht > COALESCE(dep.ht,0) + 0.005`, [inv.quote_id, id])).rows;
    if (chk.length) throw new HttpError(400, 'Les déductions d\'acompte dépassent les acomptes facturés : recalculez les déductions.');
  }
  const { company } = await loadCompany(tx as unknown as Db, storageDir);
  for (const [k, l] of [['legal_name', 'raison sociale'], ['siret', 'SIRET'], ['address_line1', 'adresse']] as const) {
    if (!company[k]) throw new HttpError(400, `Complétez d'abord ${l} dans Paramètres.`);
  }
  if (!company.vat_number) throw new HttpError(400, 'Le numéro de TVA intracommunautaire de l\'entreprise est obligatoire sur les factures (Paramètres).');
  const client = (await tx.query('SELECT name, kind, siret, vat_number, address_line1, address_line2, postal_code, city, country FROM client WHERE id=$1', [inv.client_id])).rows[0];
  if (!client.address_line1 && !client.city) throw new HttpError(400, 'Adresse de facturation du client manquante.');
  const site = inv.site_id ? (await tx.query('SELECT code, name, address_line1, postal_code, city FROM site WHERE id=$1', [inv.site_id])).rows[0] : null;
  const number = await nextDocumentNumber(tx, inv.type === 'avoir' ? 'avoir' : 'facture', new Date(inv.issue_date + 'T12:00:00'));
  // Chronologie : la date ne peut pas précéder celle de la dernière facture émise de la série
  const last = (await tx.query(`SELECT max(issue_date) d FROM invoice WHERE status='emise' AND (type='avoir') = $1`, [inv.type === 'avoir'])).rows[0].d;
  if (last && inv.issue_date < last) throw new HttpError(400, `Date antérieure à la dernière facture émise (${last}) : la numérotation doit rester chronologique.`);
  const companySnap = Object.fromEntries(['legal_name', 'legal_form', 'share_capital', 'siret', 'ape_code', 'rcs', 'vat_number', 'address_line1', 'address_line2', 'postal_code', 'city',
    'phone', 'email', 'bank_name', 'iban', 'bic', 'insurer_name', 'insurance_policy', 'insurance_coverage', 'late_penalty_text', 'invoice_footer', 'vat_on_debits'].map((k) => [k, company[k]]));
  const credited = inv.credited_invoice_id ? (await tx.query('SELECT number, issue_date FROM invoice WHERE id=$1', [inv.credited_invoice_id])).rows[0] : null;
  const quote = inv.quote_id ? (await tx.query('SELECT number FROM quote WHERE id=$1', [inv.quote_id])).rows[0] : null;
  const vatNotes = (await tx.query('SELECT rate, legal_note FROM vat_rate')).rows;
  const { logo } = await loadCompany(tx as unknown as Db, storageDir);
  const pdf = await renderInvoicePdf({
    invoice: { ...inv, number, status: 'emise' }, lines: asDocLines(lines), company: companySnap, client, site, logo, credited, quote, vatNotes,
    statement: inv.type === 'situation' ? await statementForInvoice(tx, id) : null,
  });
  const fileId = await archivePdf(tx, storageDir, pdf, `${number}.pdf`, userId);
  await tx.query(`UPDATE invoice SET number=$2, status='emise', client_snapshot=$3, company_snapshot=$4, pdf_file_id=$5, validated_at=now(), validated_by=$6 WHERE id=$1`,
    [id, number, JSON.stringify({ ...client, site }), JSON.stringify(companySnap), fileId, userId]);
  return number;
}

export async function statementForInvoice(db: Db | Tx, invoiceId: string) {
  const st = (await db.query('SELECT * FROM progress_statement WHERE invoice_id=$1', [invoiceId])).rows[0];
  if (!st) return null;
  const lines = (await db.query('SELECT * FROM progress_line WHERE statement_id=$1 ORDER BY sort', [st.id])).rows;
  return { ...st, lines };
}

export async function invoicePdfData(db: Db | Tx, storageDir: string, id: string) {
  const inv = await getInvoice(db, id);
  const lines = asDocLines(await loadInvLines(db, id));
  const { company: live, logo } = await loadCompany(db as Db, storageDir);
  const company = inv.company_snapshot ?? live;
  const client = inv.client_snapshot ?? (await db.query('SELECT name, kind, siret, vat_number, address_line1, address_line2, postal_code, city, country FROM client WHERE id=$1', [inv.client_id])).rows[0];
  const site = inv.client_snapshot?.site ?? (inv.site_id ? (await db.query('SELECT code, name, address_line1, postal_code, city FROM site WHERE id=$1', [inv.site_id])).rows[0] : null);
  const credited = inv.credited_invoice_id ? (await db.query('SELECT number, issue_date FROM invoice WHERE id=$1', [inv.credited_invoice_id])).rows[0] : null;
  const quote = inv.quote_id ? (await db.query('SELECT number FROM quote WHERE id=$1', [inv.quote_id])).rows[0] : null;
  const vatNotes = (await db.query('SELECT rate, legal_note FROM vat_rate')).rows;
  return { invoice: inv, lines, company, client, site, logo, credited, quote, vatNotes, statement: inv.type === 'situation' ? await statementForInvoice(db, id) : null };
}
