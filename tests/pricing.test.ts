import { describe, it, expect } from 'vitest';
import { computePrice, priceForMarkRate, markToMarkup, markupToMark, componentCost, PricingError, dec } from '../shared/pricing.js';

const base = { site_costs_pct: 0, overhead_pct: 0, method: 'marge' as const, margin_pct: 20 };

describe('Moteur de chiffrage', () => {
  it('100 € HT à 20 % de marge sur le prix de vente → 125 € HT (et non 120 €)', () => {
    expect(priceForMarkRate(100, 20)).toBe('125.00');
    const r = computePrice([{ kind: 'materiau', quantity: 1, unit_cost: 100 }], base);
    expect(r.prix_vente_ht).toBe('125.00');
    expect(r.marge_brute).toBe('25.00');
    expect(r.taux_marque_pct).toBe('20.00');
    expect(r.taux_majoration_pct).toBe('25.00');
  });

  it('distingue matériaux, main-d\'œuvre, déboursé sec, frais, prix de revient, prix de vente', () => {
    // 1 m² de faïence : 1,1 m² de carreau à 20 € (perte 10 % → 1,21 m² ? non : 1 × 1,10 × 20), colle 5 €, 0,8 h à 45 €
    const r = computePrice([
      { kind: 'materiau', quantity: 1, waste_pct: 10, unit_cost: 20 },
      { kind: 'materiau', quantity: 1, unit_cost: 5 },
      { kind: 'main_oeuvre', quantity: 0.8, unit_cost: 45 },
    ], { site_costs_pct: 5, overhead_pct: 10, method: 'marge', margin_pct: 20 });
    expect(r.by_kind.materiau).toBe('27.00');      // 22 + 5
    expect(r.by_kind.main_oeuvre).toBe('36.00');   // 0,8 × 45
    expect(r.debourse_sec).toBe('63.00');
    expect(r.frais_chantier).toBe('3.15');         // 5 % de 63
    expect(r.frais_generaux).toBe('6.62');         // 10 % de 66,15 = 6,615 → 6,62
    expect(r.prix_revient).toBe('72.77');          // 72,765 → 72,77
    expect(r.prix_vente_ht).toBe('90.96');         // 72,765 / 0,8 = 90,95625 → 90,96
    expect(r.marge_brute).toBe('18.19');           // 90,96 − 72,77
  });

  it('pas de double comptage : les frais généraux ne réapparaissent pas dans la marge', () => {
    const r = computePrice([{ kind: 'materiau', quantity: 1, unit_cost: 100 }], { site_costs_pct: 0, overhead_pct: 10, method: 'marge', margin_pct: 0 });
    expect(r.prix_revient).toBe('110.00');
    expect(r.prix_vente_ht).toBe('110.00');
    expect(r.marge_brute).toBe('0.00');
  });

  it('méthode coefficient : PV = DS × K, marge mesurée après frais', () => {
    const r = computePrice([{ kind: 'materiau', quantity: 2, unit_cost: 50 }], { site_costs_pct: 0, overhead_pct: 10, method: 'coefficient', coefficient: 1.5 });
    expect(r.prix_vente_ht).toBe('150.00');
    expect(r.prix_revient).toBe('110.00');
    expect(r.marge_brute).toBe('40.00');
    expect(r.coefficient).toBe('1.5000');
  });

  it('méthode prix cible : alerte vente à perte sous le prix de revient', () => {
    const r = computePrice([{ kind: 'materiau', quantity: 1, unit_cost: 100 }], { site_costs_pct: 0, overhead_pct: 0, method: 'prix_cible', target_price: 95 });
    expect(r.marge_brute).toBe('-5.00');
    expect(r.alerts.map((a) => a.code)).toContain('vente_a_perte');
  });

  it('alerte marge faible sous le seuil', () => {
    const r = computePrice([{ kind: 'materiau', quantity: 1, unit_cost: 100 }], { ...base, margin_pct: 5, min_margin_pct: 10 });
    expect(r.alerts.map((a) => a.code)).toEqual(['marge_faible']);
  });

  it('quantité nulle, composant sans prix, déboursé nul', () => {
    const r = computePrice([{ kind: 'materiau', quantity: 0, unit_cost: 100 }, { kind: 'materiel', quantity: 1, unit_cost: '' }], base);
    expect(r.debourse_sec).toBe('0.00');
    expect(r.prix_vente_ht).toBe('0.00');
    expect(r.taux_marque_pct).toBeNull();
    expect(r.alerts.map((a) => a.code)).toEqual(expect.arrayContaining(['sans_cout', 'composant_sans_prix']));
  });

  it('main-d\'œuvre sans taux saisi → taux horaire par défaut', () => {
    expect(componentCost({ kind: 'main_oeuvre', quantity: 2, unit_cost: null }, 45).toString()).toBe('90');
  });

  it('arrondis : pas d\'erreur flottante (0,1 + 0,2)', () => {
    const r = computePrice([{ kind: 'materiau', quantity: 1, unit_cost: '0.1' }, { kind: 'materiau', quantity: 1, unit_cost: '0.2' }], { ...base, margin_pct: 0 });
    expect(r.debourse_sec).toBe('0.30');
    expect(r.prix_vente_ht).toBe('0.30');
  });

  it('saisie française acceptée (virgule), saisies invalides refusées', () => {
    expect(dec('12,5')!.toString()).toBe('12.5');
    expect(() => dec('12a')).toThrow(PricingError);
    expect(() => computePrice([{ kind: 'materiau', quantity: -1, unit_cost: 1 }], base)).toThrow(/négative/);
    expect(() => computePrice([], { ...base, margin_pct: 100 })).toThrow(/taux de marque/);
    expect(() => computePrice([], { ...base, method: 'coefficient', coefficient: 0 })).toThrow(/coefficient/);
  });

  it('conversions taux de marque ↔ taux de majoration', () => {
    expect(markToMarkup(20)).toBe('25.00');
    expect(markupToMark(25)).toBe('20.00');
    expect(markupToMark(20)).toBe('16.67'); // la confusion classique : +20 % ne fait que 16,67 % de marque
  });
});
