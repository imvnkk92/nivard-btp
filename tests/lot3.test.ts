import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { setup, createUser, loginAs, seedCompany, pdfText, type Ctx } from './helpers.js';

let ctx: Ctx;
type Client = Awaited<ReturnType<typeof loginAs>>;
let admin: Client, adm: Client, cond: Client;
let clientId: string, itemId: string;

const today = new Date().toISOString().slice(0, 10);
const draft = (lines: unknown[], extra: Record<string, unknown> = {}) => ({
  doc_date: today, validity_days: 30, intro_text: 'Introduction', payment_terms: '30 % à la commande, solde à réception',
  conditions: 'Accès chantier libre', exclusions: 'Plomberie non comprise', observations: '', delay_text: '3 semaines',
  discount_pct: '0', deposit_pct: '30', lines, ...extra,
});

beforeAll(async () => {
  ctx = await setup();
  await createUser(ctx.db, 'admin@test.fr', 'admin');
  await createUser(ctx.db, 'adm@test.fr', 'administratif');
  await createUser(ctx.db, 'cond@test.fr', 'conducteur');
  admin = await loginAs(ctx.app, 'admin@test.fr');
  adm = await loginAs(ctx.app, 'adm@test.fr');
  cond = await loginAs(ctx.app, 'cond@test.fr');
  await seedCompany(ctx.db);
  clientId = (await adm.call('POST', '/api/clients', { kind: 'syndic', name: 'Syndic Exemple (fictif)', address_line1: '10 avenue Test', postal_code: '75017', city: 'Paris' })).json().id;
  itemId = (await adm.call('POST', '/api/prices', {
    code: 'PEIN-01', trade_code: 'PEIN', designation: 'Peinture acrylique murs 2 couches', unit_code: 'm²', public_price_ht: '15',
    components: [{ kind: 'materiau', quantity: '0.25', unit_cost: '8' }, { kind: 'main_oeuvre', quantity: '0.2', unit_cost: null }],
  })).json().id;
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('Devis (scénarios 2, 3, 5, 6)', () => {
  let qid: string, vid: string;
  it('création : numéro chronologique, version 1 brouillon avec valeurs par défaut', async () => {
    const r = await adm.call('POST', '/api/quotes', { client_id: clientId, title: 'Rénovation cage d\'escalier', template: 'professionnel', site_line1: '10 avenue Test', site_postal: '75017', site_city: 'Paris' });
    expect(r.statusCode).toBe(200);
    expect(r.json().number).toMatch(new RegExp(`^D${new Date().getFullYear()}-0001$`));
    qid = r.json().id; vid = r.json().version_id;
    const r2 = await adm.call('POST', '/api/quotes', { client_id: clientId, title: 'Autre' });
    expect(r2.json().number).toMatch(/-0002$/);
    const v = (await adm.call('GET', `/api/quotes/${qid}/versions/${vid}`)).json();
    expect(v).toMatchObject({ status: 'brouillon', validity_days: 30, deposit_pct: '30.000' });
  });

  it('ligne issue de la bibliothèque : prix de vente + déboursé figé ; prix marché public pour ce modèle', async () => {
    const l = (await adm.call('GET', `/api/quotes/library-line/${itemId}`)).json();
    // DS = 2 + 9 = 11 ; PR = 11 × 1,05 × 1,10 = 12,705 ; PV = 15,88125 → 15,88
    expect(l).toMatchObject({ unit_price: '15.88', unit_cost: '12.71', hours_per_unit: '0.2000' });
    expect(l.cost_by_kind).toMatchObject({ materiau: '2.0000', main_oeuvre: '9.0000' });
    expect((await adm.call('GET', `/api/quotes/library-line/${itemId}?template=marche_public`)).json().unit_price).toBe('15.00');
  });

  it('plusieurs lots, TVA 20 % et 10 %, option, totaux exacts (scénario 3)', async () => {
    const lib = (await adm.call('GET', `/api/quotes/library-line/${itemId}`)).json();
    const lines = [
      { line_type: 'section', level: 1, designation: 'Préparation' },
      { line_type: 'item', designation: 'Protection des sols', unit_code: 'ft', quantity: '1', unit_price: '350', vat_rate: '20' },
      { line_type: 'section', level: 1, designation: 'Peinture' },
      { ...lib, quantity: '120,5', vat_rate: '10' },
      { line_type: 'item', designation: 'Lasure main courante (option)', unit_code: 'ml', quantity: '30', unit_price: '12', vat_rate: '10', is_option: true },
      { line_type: 'text', designation: 'Teinte au choix du client' },
    ];
    const r = await adm.call('PUT', `/api/quotes/${qid}/versions/${vid}`, draft(lines));
    expect(r.statusCode).toBe(200);
    // 350 + 120,5 × 15,88 = 350 + 1913,54 ; TVA 70 + 191,35 ; TTC 2524,89
    expect(r.json().totals).toMatchObject({ total_ht: '2263.54', total_vat: '261.35', total_ttc: '2524.89', options_ht: '360.00', deposit_amount: '757.47' });
    expect(r.json().totals.vat).toEqual([{ rate: '20.00', base_ht: '350.00', vat: '70.00' }, { rate: '10.00', base_ht: '1913.54', vat: '191.35' }]);
    const v = (await adm.call('GET', `/api/quotes/${qid}/versions/${vid}`)).json();
    expect(v.total_ttc).toBe('2524.89');
    expect(v.lines[3].unit_cost).toBe('12.7100');
  });

  it('PDF brouillon : généré, filigrane, contenu correct (scénario 5)', async () => {
    const r = await adm.call('GET', `/api/quotes/${qid}/versions/${vid}/pdf`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    const text = await pdfText(r.rawPayload);
    for (const s of ['DEVIS N°', 'BROUILLON', 'Syndic Exemple (fictif)', 'Rénovation cage d\'escalier', 'Sous-total', '2 524,89', 'TVA 10', 'Options', 'Bon pour accord', 'Page 1 /', 'SIRET 73282932000074', 'Assurance décennale']) {
      expect(text, s).toContain(s);
    }
  });

  it('le conducteur peut lire le devis mais pas les coûts, ni le modifier', async () => {
    const v = (await cond.call('GET', `/api/quotes/${qid}/versions/${vid}`)).json();
    expect(JSON.stringify(v)).not.toMatch(/unit_cost|cost_by_kind|total_cost/);
    expect(v.totals.margin).toBeUndefined();
    expect((await cond.call('PUT', `/api/quotes/${qid}/versions/${vid}`, draft([]))).statusCode).toBe(403);
  });

  it('envoi refusé si une ligne n\'a pas de prix', async () => {
    const r2 = (await adm.call('POST', '/api/quotes', { client_id: clientId, title: 'Sans prix' })).json();
    await adm.call('PUT', `/api/quotes/${r2.id}/versions/${r2.version_id}`, draft([{ line_type: 'item', designation: 'À chiffrer', unit_code: 'u', quantity: '1', unit_price: null, vat_rate: '20' }]));
    const s = await adm.call('POST', `/api/quotes/${r2.id}/versions/${r2.version_id}/send`);
    expect(s.statusCode).toBe(400);
    expect(s.json().error).toMatch(/sans prix/);
  });

  it('envoi : version figée, PDF archivé ; la base refuse toute modification', async () => {
    const s = await adm.call('POST', `/api/quotes/${qid}/versions/${vid}/send`);
    expect(s.statusCode).toBe(200);
    expect((await adm.call('PUT', `/api/quotes/${qid}/versions/${vid}`, draft([]))).statusCode).toBe(409);
    await expect(ctx.db.query(`UPDATE quote_line SET unit_price = 1 WHERE version_id = $1`, [vid])).rejects.toThrow(/figée/);
    await expect(ctx.db.query(`UPDATE quote_version SET total_ht = 1 WHERE id = $1`, [vid])).rejects.toThrow(/figée/);
    await expect(ctx.db.query(`DELETE FROM quote_line WHERE version_id = $1`, [vid])).rejects.toThrow(/figée/);
    const arch = await adm.call('GET', `/api/quotes/${qid}/versions/${vid}/pdf?archive=1`);
    expect(arch.statusCode).toBe(200);
    expect(await pdfText(arch.rawPayload)).not.toContain('BROUILLON');
  });

  it('nouvelle version après envoi : V1 « remplacée », V2 brouillon copiée et modifiable', async () => {
    const r = await adm.call('POST', `/api/quotes/${qid}/revise`);
    expect(r.json().version).toBe(2);
    const v2 = r.json().version_id;
    const q = (await adm.call('GET', `/api/quotes/${qid}`)).json();
    expect(q.versions.map((v: { status: string }) => v.status)).toEqual(['remplace', 'brouillon']);
    const v = (await adm.call('GET', `/api/quotes/${qid}/versions/${v2}`)).json();
    expect(v.lines.length).toBe(6);
    expect(v.total_ttc).toBe('2524.89');
    // Remise globale de 5 % sur la V2
    const r2 = await adm.call('PUT', `/api/quotes/${qid}/versions/${v2}`, draft(v.lines, { discount_pct: '5' }));
    expect(r2.json().totals.total_ht).toBe('2150.36'); // 332,50 + 1817,86
    vid = v2;
  });

  it('l\'ancienne version ne peut pas être acceptée ; acceptation de la V2 → chantier créé (scénario 6)', async () => {
    const q = (await adm.call('GET', `/api/quotes/${qid}`)).json();
    const v1 = q.versions[0].id;
    expect((await adm.call('POST', `/api/quotes/${qid}/versions/${v1}/accept`, { accepted_by_name: 'M. Syndic' })).statusCode).toBe(409);
    expect((await cond.call('POST', `/api/quotes/${qid}/versions/${vid}/accept`, { accepted_by_name: 'M. Syndic' })).statusCode).toBe(403);
    const a = await adm.call('POST', `/api/quotes/${qid}/versions/${vid}/accept`, { accepted_by_name: 'M. Gestionnaire', note: 'Signé lors du rendez-vous' });
    expect(a.statusCode).toBe(200);
    expect(a.json().site_id).toBeTruthy();
    const site = (await ctx.db.query('SELECT * FROM site WHERE id=$1', [a.json().site_id])).rows[0];
    expect(site).toMatchObject({ client_id: clientId, quote_id: qid, status: 'preparation', city: 'Paris' });
    // Budget : CA HT = 2150,36 ; matériaux = 120,5 × 2 = 241 ; MO = 120,5 × 9 = 1084,50 ; 24,10 h
    const b = Object.fromEntries((await ctx.db.query(`SELECT category, amount, hours FROM site_budget WHERE site_id=$1`, [site.id])).rows.map((r) => [r.category, [r.amount, r.hours]]));
    expect(b.vente[0]).toBe('2150.36');
    expect(b.materiau[0]).toBe('241.00');
    expect(b.main_oeuvre).toEqual(['1084.50', '24.10']);
    const pdf = await pdfText((await adm.call('GET', `/api/quotes/${qid}/versions/${vid}/pdf`)).rawPayload);
    expect(pdf).toContain('Accepté par le client');
    expect(pdf).toContain('M. Gestionnaire');
  });

  it('devis accepté : plus de nouvelle version, modification uniquement par avenant', async () => {
    expect((await adm.call('POST', `/api/quotes/${qid}/revise`)).statusCode).toBe(409);
    const av = await adm.call('POST', `/api/quotes/${qid}/amendments`);
    expect(av.statusCode).toBe(200);
    const avid = av.json().version_id;
    await adm.call('PUT', `/api/quotes/${qid}/versions/${avid}`, draft([{ line_type: 'item', designation: 'Travaux supplémentaires : rebouchage fissures', unit_code: 'ml', quantity: '15', unit_price: '25', vat_rate: '10', unit_cost: '18', cost_by_kind: { main_oeuvre: '18' }, hours_per_unit: '0.4' }], { deposit_pct: '0' }));
    const s = await adm.call('POST', `/api/quotes/${qid}/versions/${avid}/send`);
    expect(s.statusCode).toBe(200);
    const v = (await adm.call('GET', `/api/quotes/${qid}/versions/${avid}`)).json();
    expect(v.amendment_number).toMatch(/^AVT\d{4}-0001$/);
    await adm.call('POST', `/api/quotes/${qid}/versions/${avid}/accept`, { accepted_by_name: 'M. Gestionnaire' });
    const sale = (await ctx.db.query(`SELECT sum(amount) s FROM site_budget WHERE category='vente' AND site_id=(SELECT id FROM site WHERE quote_id=$1)`, [qid])).rows[0].s;
    expect(sale).toBe('2525.36');
    const pdf = await pdfText((await adm.call('GET', `/api/quotes/${qid}/versions/${avid}/pdf?archive=1`)).rawPayload);
    expect(pdf).toContain('AVENANT N°');
  });

  it('historique des événements complet', async () => {
    const q = (await adm.call('GET', `/api/quotes/${qid}`)).json();
    const ev = q.events.map((e: { event: string }) => e.event).reverse();
    expect(ev).toEqual(expect.arrayContaining(['creation', 'brouillon_enregistre', 'envoye', 'nouvelle_version', 'accepte', 'avenant_cree']));
  });

  it('duplication vers un autre client, refus avec motif, liste filtrée par statut', async () => {
    const c2 = (await adm.call('POST', '/api/clients', { kind: 'particulier', name: 'M. Particulier (fictif)' })).json().id;
    const d = (await adm.call('POST', `/api/quotes/${qid}/duplicate`, { client_id: c2 })).json();
    const dq = (await adm.call('GET', `/api/quotes/${d.id}`)).json();
    expect(dq.client_id).toBe(c2);
    expect(dq.versions[0].status).toBe('brouillon');
    await adm.call('POST', `/api/quotes/${d.id}/versions/${dq.versions[0].id}/send`);
    await adm.call('POST', `/api/quotes/${d.id}/versions/${dq.versions[0].id}/refuse`, { reason: 'Trop cher' });
    expect((await adm.call('GET', '/api/quotes?status=refuse')).json().rows.map((r: { id: string }) => r.id)).toEqual([d.id]);
    expect((await adm.call('GET', '/api/quotes?status=accepte')).json().total).toBe(1);
  });

  it('expiration : un devis envoyé dont la validité est dépassée apparaît « expiré » et ne peut plus être accepté', async () => {
    const r = (await adm.call('POST', '/api/quotes', { client_id: clientId, title: 'Ancien devis' })).json();
    await adm.call('PUT', `/api/quotes/${r.id}/versions/${r.version_id}`, draft([{ line_type: 'item', designation: 'X', unit_code: 'u', quantity: '1', unit_price: '10', vat_rate: '20' }], { doc_date: '2026-01-02', validity_days: 30 }));
    await adm.call('POST', `/api/quotes/${r.id}/versions/${r.version_id}/send`);
    expect((await adm.call('GET', '/api/quotes?status=expire')).json().rows.map((x: { id: string }) => x.id)).toContain(r.id);
    expect((await adm.call('POST', `/api/quotes/${r.id}/versions/${r.version_id}/accept`, { accepted_by_name: 'X Y' })).json().error).toMatch(/expiré/);
  });

  it('modèle particulier et marché public : PDF spécifiques', async () => {
    const c2 = (await adm.call('POST', '/api/clients', { kind: 'collectivite', name: 'Mairie Exemple (fictive)' })).json().id;
    const r = (await adm.call('POST', '/api/quotes', { client_id: c2, title: 'Marché école', template: 'marche_public' })).json();
    await adm.call('PUT', `/api/quotes/${r.id}/versions/${r.version_id}`, draft([{ line_type: 'item', code: '3.2.1', designation: 'Peinture', unit_code: 'm²', quantity: '100', unit_price: '15', vat_rate: '20' }], { deposit_pct: '0' }));
    const t = await pdfText((await adm.call('GET', `/api/quotes/${r.id}/versions/${r.version_id}/pdf`)).rawPayload);
    expect(t).toContain('Arrêté le présent devis à la somme de mille huit cents euros TTC');
    expect(t).toContain('3.2.1');
  });

  it('PDF de 150 lignes : plusieurs pages numérotées, en-tête de tableau répété', async () => {
    const r = (await adm.call('POST', '/api/quotes', { client_id: clientId, title: 'Gros devis' })).json();
    const lines = Array.from({ length: 150 }, (_, i) => ({ line_type: 'item', designation: `Ouvrage n°${i + 1} avec une désignation suffisamment longue pour passer sur deux lignes dans la colonne`, unit_code: 'u', quantity: '1', unit_price: '10', vat_rate: '20' }));
    await adm.call('PUT', `/api/quotes/${r.id}/versions/${r.version_id}`, draft(lines));
    const buf = (await adm.call('GET', `/api/quotes/${r.id}/versions/${r.version_id}/pdf`)).rawPayload;
    const pdf = await PDFDocument.load(buf);
    const n = pdf.getPageCount();
    expect(n).toBeGreaterThan(3);
    const text = await pdfText(buf);
    expect(text).toContain(`Page ${n} / ${n}`);
    expect(text.split('Désignation').length - 1).toBeGreaterThanOrEqual(n - 1); // la dernière page peut ne contenir que les totaux
  });

  it('envoi refusé si les paramètres entreprise sont incomplets', async () => {
    await ctx.db.query(`UPDATE company_settings SET siret=''`);
    const r = (await adm.call('POST', '/api/quotes', { client_id: clientId, title: 'Test param' })).json();
    await adm.call('PUT', `/api/quotes/${r.id}/versions/${r.version_id}`, draft([{ line_type: 'item', designation: 'X', unit_code: 'u', quantity: '1', unit_price: '10', vat_rate: '20' }]));
    expect((await adm.call('POST', `/api/quotes/${r.id}/versions/${r.version_id}/send`)).json().error).toMatch(/Paramètres/);
    await ctx.db.query(`UPDATE company_settings SET siret='73282932000074'`);
  });
});
