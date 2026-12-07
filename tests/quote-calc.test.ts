import { describe, it, expect } from 'vitest';
import { computeTotals, lineNumbers, amountInWords, type DocLine } from '../shared/quote.js';

const item = (q: string | number, pu: string | number | null, vat = 20, extra: Partial<DocLine> = {}): DocLine => ({ line_type: 'item', designation: 'x', quantity: q, unit_price: pu, vat_rate: vat, ...extra });

describe('Totaux de devis (scénario 3)', () => {
  it('plusieurs lots, TVA 20 % et 10 %, ventilation par taux', () => {
    const lines: DocLine[] = [
      { line_type: 'section', level: 1, designation: 'Lot 1 Maçonnerie' },
      item(12.5, '48.20'),             // 602,50
      item(3, '199.99'),               // 599,97
      { line_type: 'section', level: 1, designation: 'Lot 2 Peinture' },
      item('45,3', '22.15', 10),       // 1003,395 → 1003,40
    ];
    const t = computeTotals(lines);
    expect(t.line_amounts).toEqual([null, '602.50', '599.97', null, '1003.40']);
    expect(t.sections).toEqual([{ index: 0, total_ht: '1202.47' }, { index: 3, total_ht: '1003.40' }]);
    expect(t.vat).toEqual([{ rate: '20.00', base_ht: '1202.47', vat: '240.49' }, { rate: '10.00', base_ht: '1003.40', vat: '100.34' }]);
    expect(t.total_ht).toBe('2205.87');
    expect(t.total_vat).toBe('340.83');
    expect(t.total_ttc).toBe('2546.70');
  });

  it('remise globale répartie par taux, sans écart d\'arrondi entre HT et TVA', () => {
    const t = computeTotals([item(1, 100), item(1, 50, 10)], { discount_pct: 5 });
    expect(t.total_ht_brut).toBe('150.00');
    expect(t.vat).toEqual([{ rate: '20.00', base_ht: '95.00', vat: '19.00' }, { rate: '10.00', base_ht: '47.50', vat: '4.75' }]);
    expect(t.discount_amount).toBe('7.50');
    expect(t.total_ttc).toBe('166.25');
  });

  it('remise par ligne, options exclues du total, acompte 30 %', () => {
    const t = computeTotals([item(2, 100, 20, { discount_pct: 10 }), item(1, 500, 20, { is_option: true })], { deposit_pct: 30 });
    expect(t.total_ht).toBe('180.00');
    expect(t.options_ht).toBe('500.00');
    expect(t.total_ttc).toBe('216.00');
    expect(t.deposit_amount).toBe('64.80');
  });

  it('quantité nulle, ligne sans prix, ligne de texte : avertissements sans erreur', () => {
    const t = computeTotals([item(0, 10), item(5, null), { line_type: 'text', designation: 'Nota' }]);
    expect(t.total_ttc).toBe('0.00');
    expect(t.warnings.map((w) => w.code)).toEqual(['quantite_nulle', 'sans_prix']);
  });

  it('marge du devis à partir des déboursés figés, alerte sous le coût', () => {
    const t = computeTotals([item(10, '12.50', 20, { unit_cost: '10' }), item(1, 5, 20, { unit_cost: 8 })]);
    expect(t.total_cost).toBe('108.00');
    expect(t.margin).toBe('22.00');
    expect(t.margin_pct).toBe('16.92');
    expect(t.warnings.map((w) => w.code)).toEqual(['sous_cout']);
  });

  it('arrondi au demi-centime supérieur', () => {
    expect(computeTotals([item(1, '0.005')]).total_ht).toBe('0.01');
    expect(computeTotals([item(3, '0.10')]).total_ht).toBe('0.30');
  });

  it('modification de TVA : changer le taux d\'une ligne recalcule la ventilation', () => {
    const a = computeTotals([item(1, 100, 20)]);
    const b = computeTotals([item(1, 100, 5.5)]);
    expect([a.total_ttc, b.total_ttc]).toEqual(['120.00', '105.50']);
  });

  it('valeurs hors bornes refusées', () => {
    expect(() => computeTotals([], { discount_pct: 120 })).toThrow();
    expect(() => computeTotals([], { deposit_pct: -1 })).toThrow();
  });

  it('numérotation hiérarchique', () => {
    expect(lineNumbers([{ line_type: 'section', level: 1 }, item(1, 1), { line_type: 'section', level: 2 }, item(1, 1), item(1, 1), { line_type: 'section', level: 1 }, item(1, 1)]))
      .toEqual(['1', '1.1', '1.1', '1.1.1', '1.1.2', '2', '2.1']);
  });

  it('montant en lettres', () => {
    expect(amountInWords('2546.70')).toBe('deux mille cinq cent quarante-six euros et soixante-dix centimes');
    expect(amountInWords(81)).toBe('quatre-vingt-un euros');
    expect(amountInWords(200000)).toBe('deux cent mille euros');
    expect(amountInWords(1)).toBe('un euro');
  });
});
