import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, createUser, loginAs, seedCompany, acceptedQuoteSite, pdfText, type Ctx } from './helpers.js';

let ctx: Ctx;
type Client = Awaited<ReturnType<typeof loginAs>>;
let admin: Client, adm: Client, cond: Client;
let quoteId: string, siteId: string, clientId: string;
const today = new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  ctx = await setup();
  await createUser(ctx.db, 'admin@test.fr', 'admin');
  await createUser(ctx.db, 'adm@test.fr', 'administratif');
  await createUser(ctx.db, 'cond@test.fr', 'conducteur');
  admin = await loginAs(ctx.app, 'admin@test.fr');
  adm = await loginAs(ctx.app, 'adm@test.fr');
  cond = await loginAs(ctx.app, 'cond@test.fr');
  await seedCompany(ctx.db);
  await ctx.db.query(`UPDATE company_settings SET vat_number='FR00732829320', iban='FR76 3000 6000 0112 3456 7890 189', bic='AGRIFRPP'`);
  ({ quoteId, siteId, clientId } = await acceptedQuoteSite(admin));
  await ctx.db.query(`UPDATE client SET address_line1='3 place du Marché', postal_code='92110', city='Clichy', siret='73282932000074' WHERE id=$1`, [clientId]);
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

const inv = async (id: string) => (await admin.call('GET', `/api/invoices/${id}`)).json();

describe('Facturation (scénario 9)', () => {
  let depId: string, sit1Inv: string;

  it('facture d\'acompte 30 % : brouillon sans numéro, validée avec numéro F chronologique et PDF archivé', async () => {
    const r = await adm.call('POST', '/api/invoices/deposit', { quote_id: quoteId });
    expect(r.statusCode).toBe(200);
    depId = r.json().id;
    let d = await inv(depId);
    expect(d).toMatchObject({ number: null, status: 'brouillon', type: 'acompte', total_ht: '600.00', total_vat: '60.00', total_ttc: '660.00', net_to_pay: '660.00' });
    expect((await adm.call('POST', `/api/invoices/${depId}/validate`)).statusCode).toBe(403); // l'administratif ne valide pas
    const v = await admin.call('POST', `/api/invoices/${depId}/validate`);
    expect(v.json().number).toMatch(new RegExp(`^F${new Date().getFullYear()}-0001$`));
    d = await inv(depId);
    expect(d.client_snapshot.name).toBe('Bailleur Exemple (fictif)');
    const pdf = await pdfText((await admin.call('GET', `/api/invoices/${depId}/pdf`)).rawPayload);
    for (const s of ['FACTURE D\'ACOMPTE', d.number, 'Acompte de 30 % sur devis', '660,00', 'IBAN', 'TVA acquittée sur les encaissements', 'Pas d\'escompte']) expect(pdf, s).toContain(s);
  });

  it('facture validée inaltérable (API et base)', async () => {
    expect((await admin.call('PUT', `/api/invoices/${depId}`, { issue_date: today, due_date: today, lines: [] })).statusCode).toBe(409);
    expect((await admin.call('DELETE', `/api/invoices/${depId}`)).statusCode).toBe(409);
    await expect(ctx.db.query(`UPDATE invoice SET total_ttc = 1 WHERE id=$1`, [depId])).rejects.toThrow(/avoir/);
    await expect(ctx.db.query(`DELETE FROM invoice_line WHERE invoice_id=$1`, [depId])).rejects.toThrow(/avoir/);
  });

  it('acomptes plafonnés au montant du devis', async () => {
    expect((await adm.call('POST', '/api/invoices/deposit', { quote_id: quoteId, pct: '80' })).json().error).toMatch(/dépasserait/);
  });

  it('situation n°1 à 40 % : déduction d\'acompte au prorata et retenue de garantie 5 %', async () => {
    const st = (await adm.call('POST', '/api/statements', { site_id: siteId })).json();
    const s = (await adm.call('GET', `/api/statements/${st.id}`)).json();
    expect(s.lines.length).toBe(1);
    const up = await adm.call('PUT', `/api/statements/${st.id}`, { period_end: today, retention_pct: '5', lines: [{ quote_line_id: s.lines[0].quote_line_id, cumulative_pct: '40' }] });
    expect(up.json()).toEqual({ cumulative_ht: '800.00', previous_ht: '0.00', period_ht: '800.00' });
    const v = (await admin.call('POST', `/api/statements/${st.id}/validate`)).json();
    expect(v.number).toMatch(/^S\d{4}-0001$/);
    sit1Inv = v.invoice_id;
    const d = await inv(sit1Inv);
    // 800 − 240 (30 % × 600 × 40 %… soit 600 × 0,4) = 560 HT ; TVA 56 ; TTC 616 ; RG 30,80 ; net 585,20
    expect(d).toMatchObject({ type: 'situation', total_ht: '560.00', total_vat: '56.00', total_ttc: '616.00', retention_amount: '30.80', net_to_pay: '585.20' });
    expect(d.lines.filter((l: { is_deduction: boolean }) => l.is_deduction)[0].amount_ht).toBe('-240.00');
    await admin.call('POST', `/api/invoices/${sit1Inv}/validate`);
    const pdf = await pdfText((await admin.call('GET', `/api/invoices/${sit1Inv}/pdf`)).rawPayload);
    for (const s of ['FACTURE DE SITUATION', 'Situation', '% cumulé', 'Déduction acompte', 'Retenue de garantie 5 %', '585,20']) expect(pdf, s).toContain(s);
  });

  it('situation suivante : avancement ne peut pas diminuer ; à 100 % l\'acompte est entièrement déduit', async () => {
    const st = (await adm.call('POST', '/api/statements', { site_id: siteId })).json();
    expect(st.rank).toBe(2);
    const s = (await adm.call('GET', `/api/statements/${st.id}`)).json();
    expect(s.lines[0].previous_pct).toBe('40.0000');
    const ql = s.lines[0].quote_line_id;
    expect((await adm.call('PUT', `/api/statements/${st.id}`, { period_end: today, retention_pct: '5', lines: [{ quote_line_id: ql, cumulative_pct: '30' }] })).statusCode).toBe(400);
    await adm.call('PUT', `/api/statements/${st.id}`, { period_end: today, retention_pct: '5', lines: [{ quote_line_id: ql, cumulative_pct: '100' }] });
    const v = (await admin.call('POST', `/api/statements/${st.id}/validate`)).json();
    const d = await inv(v.invoice_id);
    expect(d).toMatchObject({ total_ht: '840.00', total_vat: '84.00', total_ttc: '924.00', retention_amount: '46.20', net_to_pay: '877.80' });
    await admin.call('POST', `/api/invoices/${v.invoice_id}/validate`);
    // Total facturé HT = 600 + 560 + 840 = 2000 = montant du devis
    const f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.totals.invoiced_ht).toBe('2000.00');
    expect(f.totals.financial_progress_pct).toBe('100.00');
    expect((await adm.call('POST', '/api/statements', { site_id: siteId })).statusCode).toBe(200); // possible mais sans avancement nouveau…
    const st3 = (await adm.call('GET', `/api/statements?site_id=${siteId}`)).json().find((x: { status: string }) => x.status === 'brouillon');
    expect((await admin.call('POST', `/api/statements/${st3.id}/validate`)).json().error).toMatch(/Aucun avancement/);
    await adm.call('DELETE', `/api/statements/${st3.id}`);
  });

  it('situations validées inaltérables en base', async () => {
    await expect(ctx.db.query(`UPDATE progress_line SET cumulative_pct = 10`)).rejects.toThrow(/validée/);
  });

  it('règlements : partiel, solde, refus au-delà du solde, statut payé', async () => {
    expect((await admin.call('POST', `/api/invoices/${depId}/payments`, { paid_on: today, amount: '700', method: 'virement' })).json().error).toMatch(/solde/);
    await admin.call('POST', `/api/invoices/${depId}/payments`, { paid_on: today, amount: '400', method: 'virement', reference: 'VIR 1' });
    expect((await inv(depId)).balance).toBe('260.00');
    await admin.call('POST', `/api/invoices/${depId}/payments`, { paid_on: today, amount: '260', method: 'cheque' });
    expect((await admin.call('GET', '/api/invoices?status=payee')).json().rows.map((r: { id: string }) => r.id)).toContain(depId);
    await expect(ctx.db.query(`UPDATE payment SET amount = 1`)).rejects.toThrow();
  });

  it('retenue de garantie : libérée par un règlement dédié, plafonnée', async () => {
    expect((await admin.call('POST', `/api/invoices/${sit1Inv}/payments`, { paid_on: today, amount: '31', method: 'retenue_garantie' })).statusCode).toBe(400);
    expect((await admin.call('POST', `/api/invoices/${sit1Inv}/payments`, { paid_on: today, amount: '30.80', method: 'retenue_garantie' })).statusCode).toBe(200);
    expect((await inv(sit1Inv)).retention_released_on).toBe(today);
  });

  it('relance : enregistrée et lettre PDF générée ; impayés en retard listés', async () => {
    await ctx.db.query(`UPDATE invoice SET due_date = due_date WHERE false`); // (no-op : facture figée)
    const r = await adm.call('POST', `/api/invoices/${sit1Inv}/reminders`, { level: 1, channel: 'email' });
    expect(r.statusCode).toBe(200);
    const pdf = await pdfText((await adm.call('GET', `/api/invoices/${sit1Inv}/reminder.pdf?level=3`)).rawPayload);
    expect(pdf).toContain('MISE EN DEMEURE');
    expect(pdf).toContain('585,20');
    expect((await adm.call('GET', '/api/invoices?status=impayee')).json().total).toBe(2);
  });

  it('avoir total : plafonné au montant de la facture, réduit le solde à zéro', async () => {
    const a = (await adm.call('POST', `/api/invoices/${sit1Inv}/credit`, { mode: 'total', reason: 'Erreur de quantité' })).json();
    let d = await inv(a.id);
    expect(d).toMatchObject({ type: 'avoir', total_ttc: '616.00' });
    const v = await admin.call('POST', `/api/invoices/${a.id}/validate`);
    expect(v.json().number).toMatch(/^AV\d{4}-0001$/);
    // Un second avoir total dépasserait la facture
    const b = (await adm.call('POST', `/api/invoices/${sit1Inv}/credit`, { mode: 'total' })).json();
    expect((await admin.call('POST', `/api/invoices/${b.id}/validate`)).json().error).toMatch(/dépasserait/);
    d = await inv(sit1Inv);
    expect(Number(d.balance)).toBeLessThanOrEqual(0);
    const pdf = await pdfText((await admin.call('GET', `/api/invoices/${a.id}/pdf`)).rawPayload);
    expect(pdf).toContain('AVOIR');
    expect(pdf).toContain('Avoir sur facture');
  });

  it('facture validée refusée si le n° de TVA de l\'entreprise manque', async () => {
    await ctx.db.query(`UPDATE company_settings SET vat_number=''`);
    const f = (await adm.call('POST', '/api/invoices', { client_id: clientId, title: 'Dépannage' })).json();
    await adm.call('PUT', `/api/invoices/${f.id}`, { issue_date: today, due_date: today, lines: [{ line_type: 'item', designation: 'Déplacement', unit_code: 'u', quantity: '1', unit_price: '80', vat_rate: '20' }] });
    expect((await admin.call('POST', `/api/invoices/${f.id}/validate`)).json().error).toMatch(/TVA intracommunautaire/);
    await ctx.db.query(`UPDATE company_settings SET vat_number='FR00732829320'`);
    expect((await admin.call('POST', `/api/invoices/${f.id}/validate`)).statusCode).toBe(200);
  });

  it('numérotation des factures : continue et sans trou', async () => {
    const nums = (await ctx.db.query(`SELECT number FROM invoice WHERE type<>'avoir' AND number IS NOT NULL ORDER BY number`)).rows.map((r) => Number(r.number.split('-')[1]));
    expect(nums).toEqual(nums.map((_, i) => i + 1));
  });

  it('facture finale refusée sur un chantier facturé par situations', async () => {
    expect((await adm.call('POST', '/api/invoices/final', { quote_id: quoteId })).statusCode).toBe(409);
  });

  it('facture finale d\'un devis sans situation, avec remise globale : l\'acompte n\'est jamais remisé', async () => {
    const q = (await admin.call('POST', '/api/quotes', { client_id: clientId, title: 'Petit chantier' })).json();
    await admin.call('PUT', `/api/quotes/${q.id}/versions/${q.version_id}`, { doc_date: today, validity_days: 30, discount_pct: '10', deposit_pct: '50',
      lines: [{ line_type: 'item', designation: 'Travaux', unit_code: 'ft', quantity: '1', unit_price: '1000', vat_rate: '20' }] });
    await admin.call('POST', `/api/quotes/${q.id}/versions/${q.version_id}/accept`, { accepted_by_name: 'Client', create_site: false });
    const dep = (await adm.call('POST', '/api/invoices/deposit', { quote_id: q.id })).json().id;
    expect((await inv(dep)).total_ht).toBe('450.00'); // 50 % de 900
    await admin.call('POST', `/api/invoices/${dep}/validate`);
    const fin = (await adm.call('POST', '/api/invoices/final', { quote_id: q.id })).json().id;
    const d = await inv(fin);
    expect(d).toMatchObject({ total_ht: '450.00', total_vat: '90.00', total_ttc: '540.00', retention_pct: '5.00' }); // 900 − 450
  });
});

describe('Achats (scénario 7)', () => {
  let supId: string, poId: string;
  it('fournisseur : SIRET contrôlé, doublon refusé', async () => {
    expect((await adm.call('POST', '/api/purchases/suppliers', { name: 'X', siret: '123' })).statusCode).toBe(400);
    supId = (await adm.call('POST', '/api/purchases/suppliers', { name: 'Négoce Exemple (fictif)', payment_days: 45 })).json().id;
    expect((await adm.call('POST', '/api/purchases/suppliers', { name: 'négoce exemple (fictif)' })).statusCode).toBe(409);
  });

  it('bon de commande brouillon puis envoi avec confirmation explicite (validation humaine)', async () => {
    const r = await adm.call('POST', '/api/purchases/orders', { supplier_id: supId, site_id: siteId, order_date: today,
      lines: [{ designation: 'Sac ciment 35 kg', supplier_ref: 'CIM35', unit_code: 'u', quantity: '20', unit_price: '9,50' }, { designation: 'Sable 0/4', supplier_ref: 'SAB04', unit_code: 't', quantity: '2', unit_price: '45' }] });
    expect(r.json().number).toMatch(/^BC\d{4}-0001$/);
    poId = r.json().id;
    const po = (await adm.call('GET', `/api/purchases/orders/${poId}`)).json();
    expect(po).toMatchObject({ status: 'brouillon', total_ht: '280.00', total_vat: '56.00', total_ttc: '336.00' });
    expect((await adm.call('POST', `/api/purchases/orders/${poId}/send`, {})).statusCode).toBe(400);
    expect((await adm.call('POST', `/api/purchases/orders/${poId}/send`, { confirm: true })).json().ok).toBe(true);
    expect((await adm.call('PUT', `/api/purchases/orders/${poId}`, { supplier_id: supId, order_date: today, lines: [{ designation: 'x', quantity: '1', unit_price: '1' }] })).statusCode).toBe(409);
    const pdf = await pdfText((await adm.call('GET', `/api/purchases/orders/${poId}/pdf`)).rawPayload);
    expect(pdf).toContain('BON DE COMMANDE');
  });

  it('commande envoyée = montant engagé sur le chantier (sans double comptage une fois facturée)', async () => {
    const f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.engaged_open.materiau).toBe('280.00');
  });

  it('livraison partielle → reliquat ; dépassement refusé ; livraison complète', async () => {
    const po = (await adm.call('GET', `/api/purchases/orders/${poId}`)).json();
    const [l1, l2] = po.lines;
    const d1 = await cond.call('POST', `/api/purchases/orders/${poId}/deliveries`, { received_on: today, supplier_ref: 'BL-1', lines: [{ po_line_id: l1.id, quantity: '15' }] });
    expect(d1.statusCode).toBe(403); // le conducteur n'a pas le droit achats en écriture par défaut
    expect((await adm.call('POST', `/api/purchases/orders/${poId}/deliveries`, { received_on: today, lines: [{ po_line_id: l1.id, quantity: '15' }] })).json().status).toBe('partielle');
    expect((await adm.call('GET', `/api/purchases/orders/${poId}`)).json().lines[0].remaining).toBe('5');
    expect((await adm.call('POST', `/api/purchases/orders/${poId}/deliveries`, { received_on: today, lines: [{ po_line_id: l1.id, quantity: '6' }] })).statusCode).toBe(400);
    expect((await adm.call('POST', `/api/purchases/orders/${poId}/deliveries`, { received_on: today, lines: [{ po_line_id: l1.id, quantity: '5' }, { po_line_id: l2.id, quantity: '2' }] })).json().status).toBe('livree');
  });

  it('facture d\'achat liée à la commande : imputée au chantier, échéance selon le fournisseur, doublon refusé', async () => {
    const r = await adm.call('POST', '/api/purchases/invoices', { supplier_id: supId, supplier_ref: 'FA-2026-118', purchase_order_id: poId, invoice_date: '2026-10-01', amount_ht: '280', amount_vat: '56' });
    expect(r.json()).toMatchObject({ site_id: siteId, category: 'materiau', due_date: '2026-11-15', amount_ttc: '336.00' });
    expect((await adm.call('POST', '/api/purchases/invoices', { supplier_id: supId, supplier_ref: 'fa-2026-118', invoice_date: '2026-10-01', amount_ht: '1' })).statusCode).toBe(409);
    const f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.real.materiau).toBe('280.00');
    expect(f.engaged_open.materiau).toBe('0.00');   // plus d'engagement résiduel : pas de double comptage
    const exp = (await admin.call('GET', `/api/sites/${siteId}/expenses`)).json();
    expect(exp.some((e: { source: string }) => e.source === 'facture_fournisseur')).toBe(true);
    expect((await adm.call('GET', `/api/purchases/invoices?status=a_payer`)).json().length).toBe(1);
  });

  it('historique des prix et alerte de hausse > 5 %', async () => {
    const r = await adm.call('POST', '/api/purchases/orders', { supplier_id: supId, order_date: today, lines: [{ designation: 'Sac ciment 35 kg', supplier_ref: 'CIM35', unit_code: 'u', quantity: '10', unit_price: '10.40' }] });
    const s = (await adm.call('POST', `/api/purchases/orders/${r.json().id}/send`, { confirm: true })).json();
    expect(s.price_alerts).toEqual([expect.objectContaining({ supplier_ref: 'CIM35', previous: '9.5000', increase_pct: '9.5' })]);
    const h = (await adm.call('GET', '/api/purchases/prices?q=CIM35')).json();
    expect(h.length).toBe(2);
    expect(h[0].previous_price).toBe('9.5000');
  });

  it('écart prix prévu (bibliothèque) / prix acheté', async () => {
    await admin.call('POST', '/api/prices', { code: 'GO-CIM', trade_code: 'GO', designation: 'Chape ciment', unit_code: 'm²', components: [{ kind: 'materiau', designation: 'Ciment', quantity: '0.5', unit_cost: '8', supplier_ref: 'CIM35' }] });
    const r = await adm.call('POST', '/api/purchases/orders', { supplier_id: supId, order_date: today, lines: [{ designation: 'Sac ciment 35 kg', supplier_ref: 'CIM35', unit_code: 'u', quantity: '10', unit_price: '10.40' }] });
    const po = (await adm.call('GET', `/api/purchases/orders/${r.json().id}`)).json();
    expect(po.lines[0]).toMatchObject({ planned_unit_cost: '8.0000', variance_pct: '30.0' });
    expect((await admin.call('GET', '/api/purchases/variances')).json()[0].variance_pct).toBe('30.0');
    expect((await cond.call('GET', '/api/purchases/variances')).statusCode).toBe(403);
  });

  it('demande de prix : comparaison, fournisseur incomplet non retenu, attribution → commande en brouillon', async () => {
    const s2 = (await adm.call('POST', '/api/purchases/suppliers', { name: 'Distributeur B (fictif)' })).json().id;
    const s3 = (await adm.call('POST', '/api/purchases/suppliers', { name: 'Distributeur C (fictif)' })).json().id;
    const rq = (await adm.call('POST', '/api/purchases/requests', { title: 'Plaques de plâtre', site_id: siteId, lines: [{ designation: 'BA13 2500×1200', unit_code: 'u', quantity: '40' }, { designation: 'Rail 48', unit_code: 'ml', quantity: '100' }] })).json();
    await adm.call('POST', `/api/purchases/requests/${rq.id}/replies`, { supplier_id: supId, line_prices: ['6.90', '1.20'], delivery_fee: '45' });   // 276 + 120 + 45 = 441
    await adm.call('POST', `/api/purchases/requests/${rq.id}/replies`, { supplier_id: s2, line_prices: ['6.50', '1.35'], delivery_fee: '0' });      // 260 + 135 = 395
    await adm.call('POST', `/api/purchases/requests/${rq.id}/replies`, { supplier_id: s3, line_prices: ['5.00', null] });                           // incomplet
    const c = (await adm.call('GET', `/api/purchases/requests/${rq.id}`)).json();
    expect(c.replies.map((x: { total_ht: string; complete: boolean }) => [x.total_ht, x.complete])).toEqual([['395.00', true], ['441.00', true], ['200.00', false]]);
    expect(c.best_reply_id).toBe(c.replies[0].id);
    const a = (await adm.call('POST', `/api/purchases/requests/${rq.id}/award`, { reply_id: c.best_reply_id })).json();
    expect((await adm.call('GET', `/api/purchases/orders/${a.po_id}`)).json()).toMatchObject({ status: 'brouillon', total_ht: '395.00' });
    expect((await adm.call('POST', `/api/purchases/requests/${rq.id}/award`, { reply_id: c.best_reply_id })).statusCode).toBe(409);
  });
});

describe('Export comptable', () => {
  it('journaux ventes, achats, banque équilibrés par pièce', async () => {
    const r = await admin.call('GET', '/api/accounting/export.csv?from=2026-01-01&to=2099-12-31');
    expect(r.statusCode).toBe(200);
    const lines = r.body.replace(/^﻿/, '').trim().split('\r\n').map((l) => l.split(';'));
    expect(lines[0]).toEqual(['JournalCode', 'JournalLib', 'EcritureNum', 'EcritureDate', 'CompteNum', 'CompteLib', 'CompAuxNum', 'CompAuxLib', 'PieceRef', 'PieceDate', 'EcritureLib', 'Debit', 'Credit']);
    const by = new Map<string, number>();
    for (const l of lines.slice(1)) by.set(l[2], (by.get(l[2]) ?? 0) + Number(l[11].replace(',', '.')) - Number(l[12].replace(',', '.')));
    for (const [num, bal] of by) expect(Math.abs(bal), `écriture ${num}`).toBeLessThan(0.005);
    expect(new Set(lines.slice(1).map((l) => l[0]))).toEqual(new Set(['VT', 'HA', 'BQ']));
    expect((await adm.call('GET', '/api/accounting/export.csv?from=2026-01-01&to=2099-12-31')).statusCode).toBe(403);
  });
});
