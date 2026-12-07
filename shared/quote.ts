/**
 * Calcul des totaux d'un devis / d'une facture — fonction pure partagée
 * (serveur, interface, PDF). Décimal exact, arrondi au centime par ligne
 * puis par taux de TVA (méthode usuelle des logiciels de facturation).
 *
 *   montant ligne HT   = arrondi(quantité × PU HT × (1 − remise ligne %))
 *   base HT par taux   = Σ lignes du taux (hors options)
 *   remise globale     = appliquée à chaque base de taux : base nette = arrondi(base × (1 − remise %))
 *   TVA par taux       = arrondi(base nette × taux)
 *   TTC                = Σ bases nettes + Σ TVA
 *   acompte            = arrondi(TTC × acompte %)
 *   déboursé           = Σ quantité × déboursé unitaire (hors options)
 */
import { Decimal } from 'decimal.js';

export type LineType = 'section' | 'item' | 'text';
type Num = string | number | null | undefined;

export interface DocLine {
  line_type: LineType;
  level?: number;            // sections : 1 = lot, 2 = sous-lot
  designation?: string;
  quantity?: Num;
  unit_price?: Num;          // null = ligne sans prix
  discount_pct?: Num;
  vat_rate?: Num;
  is_option?: boolean;
  unit_cost?: Num;           // déboursé unitaire figé (facultatif)
}

export interface VatLine { rate: string; base_ht: string; vat: string }
export interface SectionTotal { index: number; total_ht: string }
export type DocWarning = { code: 'sans_prix' | 'quantite_nulle' | 'sous_cout' | 'tva_manquante'; index: number; message: string };

export interface DocTotals {
  line_amounts: (string | null)[];   // montant HT de chaque ligne (null pour sections / textes)
  sections: SectionTotal[];          // sous-total de chaque section (index de la ligne section)
  total_ht_brut: string;
  discount_amount: string;
  total_ht: string;
  vat: VatLine[];
  total_vat: string;
  total_ttc: string;
  options_ht: string;
  deposit_amount: string;
  total_cost: string | null;
  margin: string | null;
  margin_pct: string | null;
  warnings: DocWarning[];
}

const D = (v: Num) => {
  if (v === null || v === undefined || String(v).trim() === '') return new Decimal(0);
  return new Decimal(String(v).replace(',', '.').replace(/\s/g, ''));
};
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const s2 = (d: Decimal) => r2(d).toFixed(2);
const hasValue = (v: Num) => v !== null && v !== undefined && String(v).trim() !== '';

export function lineAmount(l: DocLine): Decimal {
  if (l.line_type !== 'item' || !hasValue(l.unit_price)) return new Decimal(0);
  return r2(D(l.quantity).mul(D(l.unit_price)).mul(new Decimal(1).minus(D(l.discount_pct).div(100))));
}

export function computeTotals(lines: DocLine[], opts: { discount_pct?: Num; deposit_pct?: Num } = {}): DocTotals {
  const warnings: DocWarning[] = [];
  const byRate = new Map<string, Decimal>();
  let brut = new Decimal(0), options = new Decimal(0), cost = new Decimal(0);
  let costKnown = true;
  const amounts = lines.map((l, i) => {
    if (l.line_type !== 'item') return null;
    const amt = lineAmount(l);
    if (!hasValue(l.unit_price)) warnings.push({ code: 'sans_prix', index: i, message: `Ligne « ${l.designation ?? ''} » sans prix.` });
    else if (D(l.quantity).isZero()) warnings.push({ code: 'quantite_nulle', index: i, message: `Ligne « ${l.designation ?? ''} » : quantité nulle.` });
    if (!hasValue(l.vat_rate)) warnings.push({ code: 'tva_manquante', index: i, message: `Ligne « ${l.designation ?? ''} » sans taux de TVA.` });
    if (hasValue(l.unit_cost) && hasValue(l.unit_price) && D(l.unit_price).mul(new Decimal(1).minus(D(l.discount_pct).div(100))).lt(D(l.unit_cost))) {
      warnings.push({ code: 'sous_cout', index: i, message: `Ligne « ${l.designation ?? ''} » vendue sous son déboursé.` });
    }
    if (l.is_option) { options = options.plus(amt); return amt.toFixed(2); }
    brut = brut.plus(amt);
    const rate = D(l.vat_rate).toFixed(2);
    byRate.set(rate, (byRate.get(rate) ?? new Decimal(0)).plus(amt));
    if (hasValue(l.unit_cost)) cost = cost.plus(D(l.quantity).mul(D(l.unit_cost)));
    else if (hasValue(l.unit_price)) costKnown = false;
    return amt.toFixed(2);
  });

  // Sous-totaux de sections : lignes jusqu'à la prochaine section de niveau ≤
  const sections: SectionTotal[] = [];
  lines.forEach((l, i) => {
    if (l.line_type !== 'section') return;
    const lvl = l.level ?? 1;
    let t = new Decimal(0);
    for (let j = i + 1; j < lines.length; j++) {
      const x = lines[j];
      if (x.line_type === 'section' && (x.level ?? 1) <= lvl) break;
      if (x.line_type === 'item' && !x.is_option) t = t.plus(amounts[j] ?? 0);
    }
    sections.push({ index: i, total_ht: t.toFixed(2) });
  });

  const g = D(opts.discount_pct);
  if (g.isNegative() || g.gt(100)) throw new Error('La remise globale doit être comprise entre 0 et 100 %.');
  const vat: VatLine[] = [...byRate.entries()].sort((a, b) => Number(b[0]) - Number(a[0])).map(([rate, base]) => {
    const net = r2(base.mul(new Decimal(1).minus(g.div(100))));
    return { rate, base_ht: net.toFixed(2), vat: s2(net.mul(rate).div(100)) };
  });
  const ht = vat.reduce((a, v) => a.plus(v.base_ht), new Decimal(0));
  const tva = vat.reduce((a, v) => a.plus(v.vat), new Decimal(0));
  const ttc = ht.plus(tva);
  const dep = D(opts.deposit_pct);
  if (dep.isNegative() || dep.gt(100)) throw new Error('L\'acompte doit être compris entre 0 et 100 %.');
  const costR = r2(cost);
  const hasCost = costKnown && lines.some((l) => l.line_type === 'item' && !l.is_option && hasValue(l.unit_cost));
  return {
    line_amounts: amounts,
    sections,
    total_ht_brut: brut.toFixed(2),
    discount_amount: brut.minus(ht).toFixed(2),
    total_ht: ht.toFixed(2),
    vat,
    total_vat: tva.toFixed(2),
    total_ttc: ttc.toFixed(2),
    options_ht: options.toFixed(2),
    deposit_amount: s2(ttc.mul(dep).div(100)),
    total_cost: hasCost ? costR.toFixed(2) : null,
    margin: hasCost ? ht.minus(costR).toFixed(2) : null,
    margin_pct: hasCost && !ht.isZero() ? s2(ht.minus(costR).div(ht).mul(100)) : null,
    warnings,
  };
}

/** Numérotation hiérarchique affichée : 1, 1.1, 1.1.1 (sections) et lignes. */
export function lineNumbers(lines: DocLine[]): string[] {
  let l1 = 0, l2 = 0, item = 0;
  return lines.map((l) => {
    if (l.line_type === 'section') {
      if ((l.level ?? 1) === 1) { l1++; l2 = 0; item = 0; return `${l1}`; }
      l2++; item = 0; return `${Math.max(l1, 1)}.${l2}`;
    }
    if (l.line_type === 'item') { item++; return [l1 || null, l2 || null, item].filter((x) => x !== null).join('.'); }
    return '';
  });
}

/** Montant en toutes lettres (euros) — mention appréciée sur les marchés publics. */
export function amountInWords(v: Num): string {
  const units = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
  const tens = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante'];
  const below100 = (n: number): string => {
    if (n <= 16) return units[n];
    if (n < 20) return 'dix-' + units[n - 10];
    if (n < 70) { const t = Math.floor(n / 10), u = n % 10; return tens[t] + (u === 0 ? '' : u === 1 ? ' et un' : '-' + units[u]); }
    if (n < 80) return 'soixante' + (n === 71 ? ' et onze' : '-' + below100(n - 60));
    const u = n - 80;
    return 'quatre-vingt' + (u === 0 ? 's' : '-' + below100(u));
  };
  const below1000 = (n: number): string => {
    const c = Math.floor(n / 100), r = n % 100;
    const head = c === 0 ? '' : c === 1 ? 'cent' : units[c] + ' cent' + (r === 0 ? 's' : '');
    return [head, r ? below100(r) : ''].filter(Boolean).join(' ') || 'zéro';
  };
  const words = (n: number): string => {
    if (n === 0) return 'zéro';
    const parts: string[] = [];
    const m = Math.floor(n / 1_000_000), k = Math.floor((n % 1_000_000) / 1000), r = n % 1000;
    if (m) parts.push(below1000(m).replace(/s$/, '') + (m > 1 ? ' millions' : ' million'));
    if (k) parts.push(k === 1 ? 'mille' : below1000(k).replace(/cents$/, 'cent') + ' mille');
    if (r) parts.push(below1000(r));
    return parts.join(' ');
  };
  const d = r2(D(v));
  const euros = d.trunc().toNumber(), cents = d.minus(d.trunc()).mul(100).toNumber();
  return `${words(euros)} euro${euros > 1 ? 's' : ''}${cents ? ` et ${words(cents)} centime${cents > 1 ? 's' : ''}` : ''}`;
}

/**
 * Totaux de facture : la remise globale ne s'applique qu'aux travaux ; les lignes de
 * déduction d'acompte (is_deduction, montants négatifs) s'ajoutent ensuite à la base de
 * leur taux, puis la TVA est calculée sur la base nette. Retenue de garantie sur le TTC.
 */
export function computeInvoiceTotals(lines: (DocLine & { is_deduction?: boolean })[], discountPct: Num, retentionPct: Num) {
  const work = lines.map((l) => (l.is_deduction ? { ...l, line_type: 'text' as const } : l));
  const t = computeTotals(work, { discount_pct: discountPct });
  const base = new Map(t.vat.map((v) => [v.rate, new Decimal(v.base_ht)]));
  const amounts = [...t.line_amounts];
  lines.forEach((l, i) => {
    if (!l.is_deduction || l.line_type !== 'item') return;
    const a = lineAmount(l);
    amounts[i] = a.toFixed(2);
    const rate = D(l.vat_rate).toFixed(2);
    base.set(rate, (base.get(rate) ?? new Decimal(0)).plus(a));
  });
  const vat = [...base.entries()].sort((a, b) => Number(b[0]) - Number(a[0])).map(([rate, b]) => ({ rate, base_ht: b.toFixed(2), vat: s2(b.mul(rate).div(100)) }));
  const ht = vat.reduce((a, v) => a.plus(v.base_ht), new Decimal(0));
  const tva = vat.reduce((a, v) => a.plus(v.vat), new Decimal(0));
  const ttc = ht.plus(tva);
  const retention = r2(ttc.mul(D(retentionPct)).div(100));
  return {
    ...t, line_amounts: amounts, vat, total_ht: ht.toFixed(2), total_vat: tva.toFixed(2), total_ttc: ttc.toFixed(2),
    deductions_ht: ht.minus(t.total_ht).toFixed(2), retention_amount: retention.toFixed(2), net_to_pay: ttc.minus(retention).toFixed(2),
  };
}
