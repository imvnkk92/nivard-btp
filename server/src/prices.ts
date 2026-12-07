/** Service de la bibliothèque de prix : validation, calcul, enregistrement, historique. */
import { z } from 'zod';
import type { Db, Tx } from './db.js';
import { computePrice, dec, COMPONENT_KINDS, PricingError, type ComponentInput, type PricingMethod, type PricingParams, type PricingResult } from '../../shared/pricing.js';
import { HttpError } from './app.js';

/** Champ numérique saisi en français ou en nombre → chaîne décimale normalisée, ou null. */
export const numField = (opts: { min?: number; max?: number; label?: string } = {}) =>
  z.union([z.string(), z.number(), z.null()]).optional().transform((v, ctx) => {
    try {
      const d = dec(v ?? null);
      if (d === null) return null;
      if (opts.min !== undefined && d.lt(opts.min)) { ctx.addIssue({ code: 'custom', message: `Doit être ≥ ${opts.min}` }); return z.NEVER; }
      if (opts.max !== undefined && d.gt(opts.max)) { ctx.addIssue({ code: 'custom', message: `Doit être ≤ ${opts.max}` }); return z.NEVER; }
      return d.toString();
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: (e as Error).message });
      return z.NEVER;
    }
  });

const txt = (max = 300) => z.string().trim().max(max).default('');

export const componentSchema = z.object({
  kind: z.enum(COMPONENT_KINDS),
  designation: txt(300),
  unit_code: z.string().max(10).nullable().optional().transform((v) => v || null),
  quantity: numField({ min: 0 }).transform((v) => v ?? '0'),
  waste_pct: numField({ min: 0, max: 99.999 }).transform((v) => v ?? '0'),
  unit_cost: numField({ min: 0 }),
  supplier_id: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  supplier_ref: txt(100),
});

export const itemSchema = z.object({
  code: z.string().trim().min(1, 'Code obligatoire').max(30).regex(/^[A-Za-z0-9._\-/]+$/, 'Code : lettres, chiffres, . _ - / uniquement'),
  trade_code: z.string().min(1, 'Corps d\'état obligatoire'),
  family: txt(120),
  designation: z.string().trim().min(2, 'Désignation obligatoire').max(500),
  description: txt(5000),
  observations: txt(2000),
  unit_code: z.string().min(1, 'Unité obligatoire').max(10),
  pricing_method: z.enum(['marge', 'coefficient', 'prix_cible']).default('marge'),
  site_costs_pct: numField({ min: 0, max: 99.999 }),
  overhead_pct: numField({ min: 0, max: 99.999 }),
  margin_pct: numField({ min: 0, max: 99.999 }),
  coefficient: numField({ min: 0.0001, max: 9999 }),
  target_price: numField({ min: 0 }),
  public_price_ht: numField({ min: 0 }),
  source: txt(300),
  reliability: z.enum(['verifie', 'estimation', 'a_valider']).default('a_valider'),
  price_date: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date au format AAAA-MM-JJ'), z.literal(''), z.null()]).optional().transform((v) => v || null),
  zone: txt(120),
  components: z.array(componentSchema).max(100).default([]),
});
export type ItemInput = z.infer<typeof itemSchema>;

export interface Defaults { hourly: string; site: string; overhead: string; margin: string; minMargin: string }

export async function loadDefaults(db: Db | Tx): Promise<Defaults> {
  const { rows } = await db.query(
    `SELECT default_hourly_rate AS hourly, default_site_costs_pct AS site, default_overhead_pct AS overhead,
            default_margin_pct AS margin, min_margin_alert_pct AS "minMargin" FROM company_settings WHERE id = 1`);
  return rows[0];
}

interface ItemLike {
  pricing_method: string; site_costs_pct: string | null; overhead_pct: string | null; margin_pct: string | null;
  coefficient: string | null; target_price: string | null;
}

export function paramsFor(item: ItemLike, d: Defaults): PricingParams {
  return {
    method: item.pricing_method as PricingMethod,
    site_costs_pct: item.site_costs_pct ?? d.site,
    overhead_pct: item.overhead_pct ?? d.overhead,
    margin_pct: item.margin_pct ?? d.margin,
    coefficient: item.coefficient,
    target_price: item.target_price,
    default_hourly_rate: d.hourly,
    min_margin_pct: d.minMargin,
  };
}

export function calc(item: ItemLike, components: ComponentInput[], d: Defaults): PricingResult {
  try {
    return computePrice(components, paramsFor(item, d));
  } catch (e) {
    if (e instanceof PricingError) throw new HttpError(400, e.message);
    throw e;
  }
}

async function writeCalc(tx: Tx, id: string, r: PricingResult) {
  await tx.query(
    `UPDATE price_item SET calc_debourse_sec=$2, calc_prix_revient=$3, calc_prix_vente=$4, calc_taux_marque=$5, calc_alerts=$6 WHERE id=$1`,
    [id, r.debourse_sec, r.prix_revient, r.prix_vente_ht, r.taux_marque_pct, r.alerts.map((a) => a.code)],
  );
}

async function addHistory(tx: Tx, id: string, userId: string | null, reason: string, r: PricingResult, snapshot: unknown) {
  await tx.query(
    `INSERT INTO price_history(item_id, user_id, reason, debourse_sec, prix_revient, prix_vente, snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, userId, reason, r.debourse_sec, r.prix_revient, r.prix_vente_ht, JSON.stringify(snapshot)],
  );
}

async function checkRefs(tx: Tx, input: ItemInput) {
  const t = await tx.query('SELECT 1 FROM trade WHERE code=$1', [input.trade_code]);
  if (!t.rowCount) throw new HttpError(400, `Corps d'état inconnu : ${input.trade_code}`);
  const units = new Set([input.unit_code, ...input.components.map((c) => c.unit_code).filter(Boolean) as string[]]);
  const u = await tx.query('SELECT code FROM unit WHERE code = ANY($1)', [[...units]]);
  const known = new Set(u.rows.map((r) => r.code));
  const missing = [...units].filter((x) => !known.has(x));
  if (missing.length) throw new HttpError(400, `Unité inconnue : ${missing.join(', ')}`);
}

const ITEM_COLS = ['code', 'trade_code', 'family', 'designation', 'description', 'observations', 'unit_code', 'pricing_method',
  'site_costs_pct', 'overhead_pct', 'margin_pct', 'coefficient', 'target_price', 'public_price_ht', 'source', 'reliability', 'price_date', 'zone'] as const;

/** Crée (id absent) ou met à jour un ouvrage et ses composants, recalcule, historise si le prix change. */
export async function saveItem(tx: Tx, input: ItemInput, userId: string, opts: { id?: string; reason?: string } = {}): Promise<{ id: string; result: PricingResult; priceChanged: boolean }> {
  await checkRefs(tx, input);
  const dup = await tx.query('SELECT id FROM price_item WHERE upper(code) = upper($1) AND id IS DISTINCT FROM $2', [input.code, opts.id ?? null]);
  if (dup.rowCount) throw new HttpError(409, `Le code ${input.code.toUpperCase()} existe déjà.`);
  const d = await loadDefaults(tx);
  const result = calc(input, input.components, d);
  const values = ITEM_COLS.map((c) => (c === 'code' ? input.code.toUpperCase() : input[c]));
  let id = opts.id;
  let before: { calc_debourse_sec: string; calc_prix_vente: string } | undefined;
  if (id) {
    const cur = await tx.query('SELECT calc_debourse_sec, calc_prix_vente FROM price_item WHERE id=$1 FOR UPDATE', [id]);
    if (!cur.rowCount) throw new HttpError(404, 'Ouvrage introuvable.');
    before = cur.rows[0];
    await tx.query(
      `UPDATE price_item SET ${ITEM_COLS.map((c, i) => `${c}=$${i + 2}`).join(', ')}, updated_by=$${ITEM_COLS.length + 2}, updated_at=now() WHERE id=$1`,
      [id, ...values, userId],
    );
    await tx.query('DELETE FROM price_component WHERE item_id=$1', [id]);
  } else {
    const { rows } = await tx.query(
      `INSERT INTO price_item(${ITEM_COLS.join(', ')}, created_by, updated_by) VALUES (${ITEM_COLS.map((_, i) => `$${i + 1}`).join(', ')}, $${ITEM_COLS.length + 1}, $${ITEM_COLS.length + 1}) RETURNING id`,
      [...values, userId],
    );
    id = rows[0].id as string;
  }
  for (const [i, c] of input.components.entries()) {
    await tx.query(
      `INSERT INTO price_component(item_id, sort, kind, designation, unit_code, quantity, waste_pct, unit_cost, supplier_id, supplier_ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, i, c.kind, c.designation, c.unit_code, c.quantity, c.waste_pct, c.unit_cost, c.supplier_id, c.supplier_ref],
    );
  }
  await writeCalc(tx, id, result);
  const priceChanged = !before || before.calc_debourse_sec !== result.debourse_sec || before.calc_prix_vente !== result.prix_vente_ht;
  if (priceChanged) await addHistory(tx, id, userId, opts.reason ?? (before ? 'modification' : 'creation'), result, input);
  return { id, result, priceChanged };
}

export async function loadComponents(db: Db | Tx, itemId: string) {
  const { rows } = await db.query(
    `SELECT c.kind, c.designation, c.unit_code, c.quantity, c.waste_pct, c.unit_cost, c.supplier_id, c.supplier_ref, s.name AS supplier_name
       FROM price_component c LEFT JOIN supplier s ON s.id = c.supplier_id WHERE c.item_id=$1 ORDER BY c.sort`, [itemId]);
  return rows;
}

export async function loadItemInput(db: Db | Tx, id: string): Promise<ItemInput | null> {
  const { rows } = await db.query(`SELECT ${ITEM_COLS.join(', ')} FROM price_item WHERE id=$1`, [id]);
  if (!rows[0]) return null;
  const comps = await loadComponents(db, id);
  return itemSchema.parse({ ...rows[0], components: comps.map(({ supplier_name: _n, ...c }) => c) });
}

/**
 * Recalcule toute la bibliothèque (après changement des paramètres par défaut).
 * Les devis existants ne sont jamais touchés : ils conservent leurs prix figés.
 */
export async function recomputeAll(tx: Tx, userId: string | null): Promise<number> {
  const d = await loadDefaults(tx);
  const { rows } = await tx.query(`SELECT id FROM price_item WHERE NOT is_archived FOR UPDATE`);
  let changed = 0;
  for (const { id } of rows) {
    const input = (await loadItemInput(tx, id))!;
    let r: PricingResult;
    try { r = computePrice(input.components, paramsFor(input, d)); } catch { continue; }
    const cur = (await tx.query('SELECT calc_debourse_sec, calc_prix_vente FROM price_item WHERE id=$1', [id])).rows[0];
    await writeCalc(tx, id, r);
    if (cur.calc_debourse_sec !== r.debourse_sec || cur.calc_prix_vente !== r.prix_vente_ht) {
      await addHistory(tx, id, userId, 'parametres', r, input);
      changed++;
    }
  }
  return changed;
}

/** Retire les données de coût pour les utilisateurs sans le droit prices.cost.read. */
export function stripCosts<T extends Record<string, unknown>>(item: T, canSeeCosts: boolean): T {
  if (canSeeCosts) return item;
  const hidden = ['calc_debourse_sec', 'calc_prix_revient', 'calc_taux_marque', 'site_costs_pct', 'overhead_pct', 'margin_pct', 'coefficient', 'target_price', 'calc_alerts', 'history'];
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(item).filter(([k]) => !hidden.includes(k)));
  if (Array.isArray(out.components)) {
    out.components = (out.components as Record<string, unknown>[]).map(({ unit_cost: _c, supplier_id: _s, supplier_name: _n, supplier_ref: _r, waste_pct: _w, ...rest }) => rest);
  }
  return out as T;
}
