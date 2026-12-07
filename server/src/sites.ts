/** Service chantiers : création depuis un devis, budget, coûts réels, alertes. */
import { Decimal } from 'decimal.js';
import type { Db, Tx } from './db.js';
import { nextDocumentNumber } from './sequences.js';
import { HttpError } from './app.js';

const CATS = ['materiau', 'main_oeuvre', 'materiel', 'transport', 'evacuation', 'sous_traitance', 'frais'] as const;
export type CostCat = (typeof CATS)[number];
export const CAT_LABELS: Record<string, string> = {
  materiau: 'Matériaux', main_oeuvre: 'Main-d\'œuvre', materiel: 'Matériel / location', transport: 'Transport',
  evacuation: 'Évacuation', sous_traitance: 'Sous-traitance', frais: 'Frais de chantier et généraux', vente: 'Chiffre d\'affaires HT',
};

/** Budget d'une version de devis (hors options) : coût par catégorie, heures et CA. */
export async function budgetFromVersion(db: Db | Tx, versionId: string) {
  const lines = (await db.query(`SELECT quantity, cost_by_kind, hours_per_unit, amount_ht FROM quote_line WHERE version_id=$1 AND line_type='item' AND NOT is_option`, [versionId])).rows;
  const v = (await db.query('SELECT total_ht FROM quote_version WHERE id=$1', [versionId])).rows[0];
  const cost: Record<string, Decimal> = {};
  let hours = new Decimal(0);
  for (const l of lines) {
    const q = new Decimal(l.quantity ?? 0);
    for (const [k, val] of Object.entries((l.cost_by_kind ?? {}) as Record<string, string>)) cost[k] = (cost[k] ?? new Decimal(0)).plus(q.mul(val));
    if (l.hours_per_unit) hours = hours.plus(q.mul(l.hours_per_unit));
  }
  return { cost, hours, sale: new Decimal(v.total_ht) };
}

export async function addBudget(tx: Tx, siteId: string, versionId: string, source: 'devis' | 'avenant', userId: string, label: string) {
  const b = await budgetFromVersion(tx, versionId);
  for (const [k, amount] of Object.entries(b.cost)) {
    if (amount.isZero()) continue;
    await tx.query('INSERT INTO site_budget(site_id, source, quote_version_id, category, amount, hours, label, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [siteId, source, versionId, k, amount.toDecimalPlaces(2).toFixed(2), k === 'main_oeuvre' ? b.hours.toDecimalPlaces(2).toFixed(2) : 0, label, userId]);
  }
  await tx.query('INSERT INTO site_budget(site_id, source, quote_version_id, category, amount, label, created_by) VALUES ($1,$2,$3,\'vente\',$4,$5,$6)',
    [siteId, source, versionId, b.sale.toFixed(2), label, userId]);
}

export async function createSiteFromQuote(tx: Tx, quoteId: string, versionId: string, userId: string): Promise<string> {
  const q = (await tx.query('SELECT * FROM quote WHERE id=$1', [quoteId])).rows[0];
  const existing = (await tx.query('SELECT id FROM site WHERE quote_id=$1', [quoteId])).rows[0];
  if (existing) return existing.id;
  const code = await nextDocumentNumber(tx, 'chantier');
  const site = (await tx.query(
    `INSERT INTO site(code, name, client_id, quote_id, trade_code, address_line1, address_line2, postal_code, city, project_owner, created_by)
     SELECT $1, $2, q.client_id, q.id, q.trade_code, q.site_line1, q.site_line2, q.site_postal, q.site_city, c.name, $4
       FROM quote q JOIN client c ON c.id=q.client_id WHERE q.id=$3 RETURNING id`,
    [code, q.title, quoteId, userId])).rows[0];
  await addBudget(tx, site.id, versionId, 'devis', userId, `Devis ${q.number}`);
  return site.id;
}

/** Montant au format français pour les messages (1 234,50 €). */
const eurFr = (d: Decimal | string) => `${new Decimal(d).toDecimalPlaces(2).toNumber().toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\u202f/g, ' ')} €`;

const ZERO = () => Object.fromEntries([...CATS, 'vente'].map((c) => [c, new Decimal(0)])) as Record<string, Decimal>;
const fix = (o: Record<string, Decimal>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.toDecimalPlaces(2).toFixed(2)]));

/**
 * Synthèse financière d'un chantier.
 * - budget : devis + avenants acceptés + ajustements ;
 * - réel : heures VALIDÉES + dépenses directes + factures fournisseurs imputées ;
 * - engagé : réel + commandes non encore facturées ;
 * - heures prévues / déclarées / validées distinguées.
 */
export async function siteFinance(db: Db | Tx, siteId: string) {
  const budget = ZERO(), real = ZERO(), engagedOpen = ZERO();
  let plannedHours = new Decimal(0);
  for (const r of (await db.query('SELECT category, sum(amount) a, sum(hours) h FROM site_budget WHERE site_id=$1 GROUP BY category', [siteId])).rows) {
    budget[r.category] = new Decimal(r.a);
    if (r.category === 'main_oeuvre') plannedHours = new Decimal(r.h);
  }
  const ts = (await db.query(
    `SELECT status, sum(hours_normal + hours_overtime + hours_travel) h, sum(cost) c FROM timesheet WHERE site_id=$1 GROUP BY status`, [siteId])).rows;
  const hours = { prevues: plannedHours, declarees: new Decimal(0), validees: new Decimal(0) };
  for (const r of ts) {
    if (r.status === 'declare') hours.declarees = new Decimal(r.h);
    if (r.status === 'valide') { hours.validees = new Decimal(r.h); real.main_oeuvre = real.main_oeuvre.plus(r.c); }
  }
  for (const r of (await db.query('SELECT category, sum(amount_ht) a FROM site_expense WHERE site_id=$1 GROUP BY category', [siteId])).rows) {
    real[r.category] = real[r.category].plus(r.a);
  }
  // Lot 5 : factures fournisseurs et commandes (tables présentes à partir de la migration 005)
  const hasPurchases = (await db.query(`SELECT to_regclass('supplier_invoice') IS NOT NULL AS ok`)).rows[0].ok;
  if (hasPurchases) {
    for (const r of (await db.query(`SELECT category, sum(amount_ht) a FROM supplier_invoice WHERE site_id=$1 AND status <> 'annulee' GROUP BY category`, [siteId])).rows) {
      real[r.category] = real[r.category].plus(r.a);
    }
    for (const r of (await db.query(
      `SELECT po.category, sum(po.total_ht - COALESCE((SELECT sum(si.amount_ht) FROM supplier_invoice si WHERE si.purchase_order_id = po.id AND si.status <> 'annulee'), 0)) a
         FROM purchase_order po WHERE po.site_id=$1 AND po.status NOT IN ('brouillon','annulee') GROUP BY po.category`, [siteId])).rows) {
      const a = Decimal.max(new Decimal(r.a ?? 0), 0);
      engagedOpen[r.category] = engagedOpen[r.category].plus(a);
    }
  }
  const sum = (o: Record<string, Decimal>) => CATS.reduce((a, k) => a.plus(o[k]), new Decimal(0));
  const budgetCost = sum(budget), realCost = sum(real), engaged = realCost.plus(sum(engagedOpen));
  const sale = budget.vente;
  const site = (await db.query('SELECT progress_pct FROM site WHERE id=$1', [siteId])).rows[0];
  const progress = new Decimal(site?.progress_pct ?? 0).div(100);
  let invoiced = new Decimal(0), cashed = new Decimal(0);
  if (hasPurchases) {
    const inv = (await db.query(
      `SELECT COALESCE(sum(CASE WHEN type='avoir' THEN -total_ht ELSE total_ht END),0) ht,
              COALESCE((SELECT sum(p.amount) FROM payment p JOIN invoice i2 ON i2.id=p.invoice_id WHERE i2.site_id=$1),0) paid
         FROM invoice WHERE site_id=$1 AND status <> 'brouillon'`, [siteId])).rows[0];
    invoiced = new Decimal(inv.ht); cashed = new Decimal(inv.paid);
  }
  // Lignes vendues sans coût prévu (saisie libre) : la marge prévue serait surestimée → alerte explicite
  const uncosted = new Decimal((await db.query(
    `SELECT COALESCE(sum(l.amount_ht),0) a FROM quote_line l WHERE l.line_type='item' AND NOT l.is_option
        AND l.version_id IN (SELECT quote_version_id FROM site_budget WHERE site_id=$1 AND quote_version_id IS NOT NULL)
        AND (l.cost_by_kind IS NULL OR l.cost_by_kind = '{}'::jsonb)`, [siteId])).rows[0].a);
  const forecastMargin = sale.minus(budgetCost);
  // Coût projeté à fin de chantier : réel ÷ avancement (si avancement connu), sinon budget
  const projectedCost = progress.gt(0.05) ? realCost.div(progress) : budgetCost;
  const projectedMargin = sale.minus(Decimal.max(projectedCost, realCost));
  const alerts: { code: string; message: string; level: 'warn' | 'err' }[] = [];
  if (uncosted.gt(0)) alerts.push({ code: 'budget_incomplet', level: 'warn', message: `Budget incomplet : ${eurFr(uncosted)} HT de travaux vendus sans coût prévu (lignes saisies sans ouvrage). La marge prévue est surestimée : ajustez le budget.` });
  for (const k of CATS) {
    if (budget[k].gt(0) && real[k].gt(budget[k])) alerts.push({ code: 'depassement', level: 'err', message: `${CAT_LABELS[k]} : dépense réelle ${eurFr(real[k])} > budget ${eurFr(budget[k])}` });
    else if (budget[k].isZero() && real[k].gt(0)) alerts.push({ code: 'hors_budget', level: 'warn', message: `${CAT_LABELS[k]} : dépense non prévue au budget (${eurFr(real[k])})` });
  }
  if (budgetCost.gt(0) && engaged.gt(budgetCost)) alerts.push({ code: 'engage', level: 'err', message: `Montant engagé (${eurFr(engaged)}) supérieur au budget total (${eurFr(budgetCost)})` });
  if (plannedHours.gt(0) && hours.validees.gt(plannedHours)) alerts.push({ code: 'heures', level: 'err', message: `Heures validées (${hours.validees}) > heures prévues (${plannedHours})` });
  if (sale.gt(0) && projectedMargin.lt(forecastMargin.mul(0.9)) && progress.gt(0.05)) {
    alerts.push({ code: 'marge', level: 'warn', message: `Marge qui se dégrade : projetée ${eurFr(projectedMargin)} contre ${eurFr(forecastMargin)} prévus` });
  }
  return {
    budget: fix(budget), real: fix(real), engaged_open: fix(engagedOpen),
    totals: {
      sale: sale.toFixed(2), budget_cost: budgetCost.toFixed(2), real_cost: realCost.toFixed(2), engaged: engaged.toFixed(2),
      remaining_to_engage: Decimal.max(budgetCost.minus(engaged), 0).toFixed(2), uncosted_sale_ht: uncosted.toFixed(2),
      forecast_margin: forecastMargin.toFixed(2), forecast_margin_pct: sale.isZero() ? null : forecastMargin.div(sale).mul(100).toDecimalPlaces(2).toFixed(2),
      projected_cost: projectedCost.toDecimalPlaces(2).toFixed(2), projected_margin: projectedMargin.toDecimalPlaces(2).toFixed(2),
      invoiced_ht: invoiced.toFixed(2), cashed_ttc: cashed.toFixed(2),
      financial_progress_pct: sale.isZero() ? '0.00' : invoiced.div(sale).mul(100).toDecimalPlaces(2).toFixed(2),
      physical_progress_pct: new Decimal(site?.progress_pct ?? 0).toFixed(2),
    },
    hours: { prevues: hours.prevues.toFixed(2), declarees: hours.declarees.toFixed(2), validees: hours.validees.toFixed(2) },
    alerts,
  };
}

export async function siteDelays(db: Db | Tx, siteId: string) {
  const s = (await db.query('SELECT status, planned_end FROM site WHERE id=$1', [siteId])).rows[0];
  if (!s) throw new HttpError(404, 'Chantier introuvable.');
  const late = (await db.query(`SELECT id, title, end_date FROM site_task WHERE site_id=$1 AND end_date < current_date AND progress_pct < 100 ORDER BY end_date`, [siteId])).rows;
  const siteLate = s.status !== 'termine' && s.planned_end && s.planned_end < new Date().toISOString().slice(0, 10);
  return { site_late: !!siteLate, late_tasks: late };
}

export function timesheetCost(h: { hours_normal: string; hours_overtime: string; hours_travel: string }, hourly: string, mult: string): string {
  const r = new Decimal(hourly);
  return new Decimal(h.hours_normal).mul(r).plus(new Decimal(h.hours_overtime).mul(r).mul(mult)).plus(new Decimal(h.hours_travel).mul(r)).toDecimalPlaces(2).toFixed(2);
}
