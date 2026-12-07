/**
 * Comparateur de prix fournisseurs.
 * - Deux offres ne sont comparées que si elles partagent la même clé d'équivalence technique
 *   (spec_key, validée par l'utilisateur) ET la même unité : jamais sur la seule ressemblance du nom.
 * - Le « moins cher » n'est désigné que parmi les offres vérifiées (catalogue, pro, négocié) et non périmées.
 */
import { Decimal } from 'decimal.js';

export interface Offer {
  id: string; supplier_id: string; supplier_name: string; designation: string; spec_key: string; unit_code: string | null; pack_qty: string; pack_label: string;
  unit_price: string; vat_rate: string; price_status: string; price_date: string; valid_until: string | null; delivery_fee: string | null; free_delivery_from: string | null;
  lead_time_days: number | null; availability: string; agency: string; url: string; discount_pct: string; checked_at: string;
}
export type Verification = 'verifie' | 'perime' | 'non_verifie';

export function verification(o: Pick<Offer, 'price_status' | 'price_date' | 'valid_until'>, validityDays: number, today = new Date()): { state: Verification; reason: string } {
  const t = today.toISOString().slice(0, 10);
  if (o.price_status === 'estime' || o.price_status === 'non_verifie') return { state: 'non_verifie', reason: o.price_status === 'estime' ? 'Prix estimé' : 'Prix non vérifié' };
  if (o.valid_until && o.valid_until < t) return { state: 'perime', reason: `Validité dépassée (${o.valid_until})` };
  const age = (today.getTime() - new Date(o.price_date + 'T12:00:00').getTime()) / 86400000;
  if (!o.valid_until && age > validityDays) return { state: 'perime', reason: `Prix daté du ${o.price_date} (plus de ${validityDays} jours)` };
  return { state: 'verifie', reason: { catalogue: 'Prix catalogue public', pro: 'Prix professionnel (compte connecté)', negocie: 'Prix négocié NIVARD' }[o.price_status] ?? o.price_status };
}

export interface CompareInput { quantity: string; waste_pct: string; planned_unit_cost?: string | null }

export function costFor(o: Offer, inp: CompareInput) {
  const need = new Decimal(inp.quantity).mul(new Decimal(1).plus(new Decimal(inp.waste_pct || '0').div(100)));
  const packs = need.div(o.pack_qty).toDecimalPlaces(0, Decimal.ROUND_UP);
  const bought = packs.mul(o.pack_qty);
  const goods = packs.mul(o.unit_price).mul(new Decimal(1).minus(new Decimal(o.discount_pct || '0').div(100))).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const freeFrom = o.free_delivery_from === null ? null : new Decimal(o.free_delivery_from);
  const delivery = o.delivery_fee === null ? new Decimal(0) : freeFrom !== null && goods.gte(freeFrom) ? new Decimal(0) : new Decimal(o.delivery_fee);
  const total = goods.plus(delivery);
  const unitComparable = need.isZero() ? new Decimal(0) : total.div(need);
  const planned = inp.planned_unit_cost ? need.mul(inp.planned_unit_cost).toDecimalPlaces(2) : null;
  return {
    need: need.toDecimalPlaces(4).toString(), packs: packs.toString(), bought: bought.toString(), goods_ht: goods.toFixed(2), delivery_ht: delivery.toFixed(2), total_ht: total.toFixed(2),
    unit_cost_comparable: unitComparable.toDecimalPlaces(4).toString(), surplus: bought.minus(need).toDecimalPlaces(4).toString(),
    vs_planned: planned ? total.minus(planned).toFixed(2) : null,
  };
}

export function compare(offers: Offer[], inp: CompareInput, validityDays: number, today = new Date()) {
  const ref = offers[0];
  const rows = offers.map((o) => {
    const v = verification(o, validityDays, today);
    const comparable = !!o.spec_key && o.spec_key === ref.spec_key && o.unit_code === ref.unit_code;
    return { offer: o, verification: v, comparable, ...costFor(o, inp) };
  });
  const eligible = rows.filter((r) => r.comparable && r.verification.state === 'verifie').sort((a, b) => Number(a.total_ht) - Number(b.total_ht));
  return {
    spec_key: ref.spec_key, unit_code: ref.unit_code, rows: rows.sort((a, b) => Number(a.total_ht) - Number(b.total_ht)),
    cheapest_id: eligible[0]?.offer.id ?? null,
    note: eligible.length ? null : 'Aucune offre vérifiée et à jour : pas de recommandation de prix.',
  };
}
