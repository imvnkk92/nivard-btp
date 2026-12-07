/**
 * Moteur de chiffrage BTP — NIVARD BTP Gestion.
 * Fonction pure, partagée par le serveur et l'interface (simulation en direct).
 * Tous les calculs en décimal exact (decimal.js) ; arrondi au centime uniquement
 * sur les résultats affichés.
 *
 * Définitions retenues (documentées dans docs/CHIFFRAGE.md) :
 *   coût d'un composant      = quantité × (1 + perte %) × prix unitaire HT
 *   déboursé sec (DS)        = Σ composants (matériaux, main-d'œuvre, matériel, transport, évacuation, sous-traitance)
 *   frais de chantier (FC)   = DS × taux FC
 *   frais généraux (FG)      = (DS + FC) × taux FG
 *   prix de revient (PR)     = DS + FC + FG
 *   prix de vente HT (PV), selon la méthode :
 *     - « marge »            : PV = PR ÷ (1 − taux de marque)       ← 100 € à 20 % = 125 €, pas 120 €
 *     - « coefficient »      : PV = DS × K   (K couvre FC + FG + marge ; FC et FG restent calculés pour mesurer la marge réelle)
 *     - « prix_cible »       : PV imposé
 *   marge brute              = PV − PR
 *   taux de marque           = marge ÷ PV        (marge sur le prix de vente)
 *   taux de majoration       = marge ÷ PR        (marge sur le coût de revient)
 *   coefficient effectif     = PV ÷ DS
 * Chaque coût n'est compté qu'une fois : FC et FG sont des pourcentages du
 * déboursé, jamais ajoutés une seconde fois dans la marge.
 */
import { Decimal } from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const COMPONENT_KINDS = ['materiau', 'main_oeuvre', 'materiel', 'transport', 'evacuation', 'sous_traitance'] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];
export const COMPONENT_LABELS: Record<ComponentKind, string> = {
  materiau: 'Matériaux / fournitures',
  main_oeuvre: 'Main-d\'œuvre',
  materiel: 'Matériel / location',
  transport: 'Transport',
  evacuation: 'Évacuation des déchets',
  sous_traitance: 'Sous-traitance',
};

export type PricingMethod = 'marge' | 'coefficient' | 'prix_cible';
type Num = string | number | null | undefined;

export interface ComponentInput {
  kind: ComponentKind;
  quantity: Num;     // consommation par unité d'ouvrage
  waste_pct?: Num;   // taux de perte en %
  unit_cost: Num;    // prix unitaire HT (pour la main-d'œuvre : taux horaire ; vide = taux par défaut)
}

export interface PricingParams {
  site_costs_pct: Num;
  overhead_pct: Num;
  method: PricingMethod;
  margin_pct?: Num;      // taux de marque cible (méthode « marge »)
  coefficient?: Num;     // méthode « coefficient »
  target_price?: Num;    // méthode « prix_cible »
  default_hourly_rate?: Num;
  min_margin_pct?: Num;  // seuil d'alerte
}

export type AlertCode = 'vente_a_perte' | 'marge_faible' | 'sans_cout' | 'composant_sans_prix' | 'parametre_invalide';
export interface Alert { code: AlertCode; message: string }

export interface PricingResult {
  by_kind: Record<ComponentKind, string>;
  components: string[];          // coût de chaque composant (même ordre)
  debourse_sec: string;
  frais_chantier: string;
  frais_generaux: string;
  prix_revient: string;
  prix_vente_ht: string;
  marge_brute: string;
  taux_marque_pct: string | null;
  taux_majoration_pct: string | null;
  coefficient: string | null;
  alerts: Alert[];
}

export class PricingError extends Error {}

/** Convertit une saisie (« 12,5 », 12.5, '') en Decimal ; vide → null. */
export function dec(v: Num): Decimal | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
  if (s === '') return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new PricingError(`Nombre invalide : « ${v} »`);
  return new Decimal(s);
}
const d0 = (v: Num) => dec(v) ?? new Decimal(0);
const money = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const pct = (d: Decimal) => d.mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

export function componentCost(c: ComponentInput, defaultHourlyRate?: Num): Decimal {
  const qty = d0(c.quantity);
  const waste = d0(c.waste_pct);
  if (qty.isNegative()) throw new PricingError('Une quantité ne peut pas être négative.');
  if (waste.isNegative() || waste.gte(100)) throw new PricingError('Le taux de perte doit être compris entre 0 et 100 %.');
  let pu = dec(c.unit_cost);
  if (pu === null && c.kind === 'main_oeuvre') pu = dec(defaultHourlyRate);
  if (pu === null) return new Decimal(0);
  if (pu.isNegative()) throw new PricingError('Un prix unitaire ne peut pas être négatif.');
  return qty.mul(waste.div(100).plus(1)).mul(pu);
}

export function computePrice(components: ComponentInput[], p: PricingParams): PricingResult {
  const alerts: Alert[] = [];
  const byKind = Object.fromEntries(COMPONENT_KINDS.map((k) => [k, new Decimal(0)])) as Record<ComponentKind, Decimal>;
  const costs = components.map((c) => {
    if (!COMPONENT_KINDS.includes(c.kind)) throw new PricingError(`Type de composant inconnu : ${c.kind}`);
    const cost = componentCost(c, p.default_hourly_rate);
    byKind[c.kind] = byKind[c.kind].plus(cost);
    const noPrice = dec(c.unit_cost) === null && !(c.kind === 'main_oeuvre' && dec(p.default_hourly_rate) !== null);
    if (noPrice && !d0(c.quantity).isZero()) alerts.push({ code: 'composant_sans_prix', message: 'Un composant n\'a pas de prix unitaire.' });
    return cost;
  });
  const ds = Object.values(byKind).reduce((a, b) => a.plus(b), new Decimal(0));
  const fcPct = d0(p.site_costs_pct), fgPct = d0(p.overhead_pct);
  if (fcPct.isNegative() || fgPct.isNegative()) throw new PricingError('Les taux de frais ne peuvent pas être négatifs.');
  const fc = ds.mul(fcPct).div(100);
  const fg = ds.plus(fc).mul(fgPct).div(100);
  const pr = ds.plus(fc).plus(fg);

  let pv: Decimal;
  switch (p.method) {
    case 'marge': {
      const m = d0(p.margin_pct);
      if (m.isNegative() || m.gte(100)) throw new PricingError('Le taux de marque doit être compris entre 0 et 100 % (exclu).');
      pv = pr.div(new Decimal(1).minus(m.div(100)));
      break;
    }
    case 'coefficient': {
      const k = dec(p.coefficient);
      if (k === null || k.lte(0)) throw new PricingError('Le coefficient doit être supérieur à 0.');
      pv = ds.mul(k);
      break;
    }
    case 'prix_cible': {
      const t = dec(p.target_price);
      if (t === null || t.isNegative()) throw new PricingError('Indiquez un prix de vente cible positif.');
      pv = t;
      break;
    }
    default:
      throw new PricingError('Méthode de calcul inconnue.');
  }
  // Le prix affiché est arrondi au centime ; les marges sont calculées sur ce prix arrondi
  const pvR = pv.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const prR = pr.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const marge = pvR.minus(prR);

  if (ds.isZero()) alerts.push({ code: 'sans_cout', message: 'Déboursé nul : aucun coût n\'est renseigné.' });
  if (pvR.lt(prR)) alerts.push({ code: 'vente_a_perte', message: 'Prix de vente inférieur au prix de revient : vente à perte.' });
  const tauxMarque = pvR.isZero() ? null : marge.div(pvR);
  const minM = dec(p.min_margin_pct);
  if (tauxMarque && minM && !pvR.lt(prR) && tauxMarque.mul(100).lt(minM)) {
    alerts.push({ code: 'marge_faible', message: `Taux de marque inférieur au seuil de ${minM.toString()} %.` });
  }
  return {
    by_kind: Object.fromEntries(COMPONENT_KINDS.map((k) => [k, money(byKind[k])])) as Record<ComponentKind, string>,
    components: costs.map(money),
    debourse_sec: money(ds),
    frais_chantier: money(fc),
    frais_generaux: money(fg),
    prix_revient: money(pr),
    prix_vente_ht: money(pvR),
    marge_brute: money(marge),
    taux_marque_pct: tauxMarque ? pct(tauxMarque) : null,
    taux_majoration_pct: prR.isZero() ? null : pct(marge.div(prR)),
    coefficient: ds.isZero() ? null : pvR.div(ds).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4),
    alerts: dedupe(alerts),
  };
}

function dedupe(a: Alert[]): Alert[] {
  const seen = new Set<string>();
  return a.filter((x) => (seen.has(x.code) ? false : (seen.add(x.code), true)));
}

/** Prix de vente pour un taux de marque donné (sans frais) : coût ÷ (1 − m). */
export function priceForMarkRate(cost: Num, marginPct: Num): string {
  const m = d0(marginPct);
  if (m.isNegative() || m.gte(100)) throw new PricingError('Le taux de marque doit être compris entre 0 et 100 % (exclu).');
  return money(d0(cost).div(new Decimal(1).minus(m.div(100))));
}

/** Conversions entre taux de marque et taux de majoration. */
export const markToMarkup = (mark: Num) => pct(d0(mark).div(100).div(new Decimal(1).minus(d0(mark).div(100))));
export const markupToMark = (markup: Num) => pct(d0(markup).div(100).div(new Decimal(1).plus(d0(markup).div(100))));
