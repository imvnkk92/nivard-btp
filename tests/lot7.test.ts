import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import ExcelJS from 'exceljs';
import { createUser, loginAs, seedCompany, acceptedQuoteSite, pdfText, PWD, type Ctx } from './helpers.js';
import { loadConfig } from '../server/src/config.js';
import { createPool } from '../server/src/db.js';
import { migrate } from '../server/src/migrate.js';
import { buildApp } from '../server/src/app.js';
import { resetIpLimiter } from '../server/src/routes/auth.js';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Fetcher } from '../server/src/tenderwatch.js';
import { scoreNotice, normalizeBoamp } from '../server/src/tenderwatch.js';
import { encryptSecret, decryptSecret } from '../server/src/secrets.js';

let ctx: Ctx;
type Client = Awaited<ReturnType<typeof loginAs>>;
let admin: Client, cond: Client;
const future = (d: number) => new Date(Date.now() + d * 86400000).toISOString();
const today = new Date().toISOString().slice(0, 10);

// ---- Faux serveur BOAMP (format Opendatasoft v2.1) piloté par les tests ----
let boampMode: 'ok' | 'down' | 'http500' | 'where400' = 'ok';
let boampRecords: Record<string, unknown>[] = [];
const calls: string[] = [];
const fakeFetch: Fetcher = async (url) => {
  calls.push(url);
  if (boampMode === 'down') throw new Error('getaddrinfo ENOTFOUND boamp-datadila.opendatasoft.com');
  if (boampMode === 'http500') return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
  if (boampMode === 'where400' && url.includes('where=')) return { ok: false, status: 400, json: async () => ({ error: 'Unknown field' }), text: async () => '' };
  return { ok: true, status: 200, json: async () => ({ total_count: boampRecords.length, results: boampRecords }), text: async () => '' };
};
const rec = (id: string, objet: string, extra: Record<string, unknown> = {}) => ({
  idweb: id, objet, nomacheteur: 'Ville de Clichy (fictif)', dateparution: today, datelimitereponse: future(25), code_departement: ['92'],
  descripteur_libelle: ['Peinture', 'Travaux de rénovation'], type_marche: ['TRAVAUX'], nature_libelle: 'Avis de marché', procedure_libelle: 'Procédure adaptée', ...extra,
});

beforeAll(async () => {
  // Application de test avec le faux serveur BOAMP injecté
  const base = loadConfig({ NODE_ENV: 'test' });
  const storage = await mkdtemp(path.join(os.tmpdir(), 'nivard-test-'));
  const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: base.TEST_DATABASE_URL!, STORAGE_DIR: storage });
  const db = createPool(base.TEST_DATABASE_URL!);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const app = await buildApp(db, cfg, { fetcher: fakeFetch });
  resetIpLimiter();
  ctx = { db, app, storage, testUrl: base.TEST_DATABASE_URL! };
  await createUser(ctx.db, 'admin@test.fr', 'admin');
  await createUser(ctx.db, 'cond@test.fr', 'conducteur');
  admin = await loginAs(ctx.app, 'admin@test.fr');
  cond = await loginAs(ctx.app, 'cond@test.fr');
  await seedCompany(ctx.db);
  void PWD;
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('Veille appels d\'offres (tests 1, 2, 8)', () => {
  it('connecteur BOAMP : annonces récupérées, filtrées par le profil de veille, notées avec justification', async () => {
    boampRecords = [
      rec('26-100001', 'Travaux de peinture et remise en état des classes – école Jaurès'),
      rec('26-100002', 'Fourniture de denrées alimentaires', { type_marche: ['FOURNITURES'] }),
      rec('26-100003', 'Réfection des sols – gymnase', { code_departement: ['69'] }),
      rec('26-100004', 'Rénovation lourde avec désamiantage et ascenseur – collège', { code_departement: ['93'] }),
      rec('26-100005', 'Avis d\'attribution – peinture mairie', { nature_libelle: 'Avis d\'attribution' }),
    ];
    const r = (await admin.call('POST', '/api/watch/connectors/boamp/run')).json();
    expect(r).toMatchObject({ status: 'connecte', fetched: 5, created: 2, filtered: 3 });
    expect(calls[0]).toContain('where=dateparution');
    const list = (await admin.call('GET', '/api/watch/notices')).json();
    expect(list.map((n: { source_id: string }) => n.source_id)).toEqual(['26-100001', '26-100004']);
    const top = list[0];
    expect(top.score).toBeGreaterThanOrEqual(70);
    const crit = top.score_details.map((d: { criterion: string }) => d.criterion);
    expect(crit).toEqual(expect.arrayContaining(['Corps d\'état maîtrisés', 'Localisation', 'Montant estimé', 'Références disponibles', 'Délai de réponse']));
    const risky = list[1];
    expect(risky.score_details.find((d: { criterion: string }) => d.criterion.startsWith('Risque')).reason).toMatch(/desamiantage|ascenseur/);
    const c = (await admin.call('GET', '/api/watch/connectors')).json().find((x: { code: string }) => x.code === 'boamp');
    expect(c).toMatchObject({ status: 'connecte', last_error: null });
  });

  it('dédoublonnage : même annonce relue → mise à jour historisée ; republication → regroupée', async () => {
    boampRecords = [
      rec('26-100001', 'Travaux de peinture et remise en état des classes – école Jean Jaurès', { datelimitereponse: future(30) }),
      rec('26-100099', 'Travaux de peinture et remise en état des classes - école Jaurès (rectificatif)', { nature_libelle: 'Avis rectificatif' }),
    ];
    const r = (await admin.call('POST', '/api/watch/connectors/boamp/run')).json();
    expect(r).toMatchObject({ created: 1, updated: 1, grouped: 1 });
    const list = (await admin.call('GET', '/api/watch/notices')).json();
    const g = list.find((n: { title: string }) => /Jaur/.test(n.title));
    expect(g.duplicates).toBe(2);
    expect(list.filter((n: { title: string }) => /Jaur/.test(n.title)).length).toBe(1);
    const first = (await ctx.db.query(`SELECT versions FROM tender_notice WHERE source_id='26-100001'`)).rows[0];
    expect(first.versions.length).toBe(1);
    expect(first.versions[0].title).toMatch(/école Jaurès$/);
  });

  it('source indisponible : statut « erreur temporaire » et message clair, aucune donnée perdue', async () => {
    boampMode = 'down';
    const r = (await admin.call('POST', '/api/watch/connectors/boamp/run')).json();
    expect(r.status).toBe('erreur_temporaire');
    expect(r.error).toMatch(/Connexion impossible au BOAMP/);
    boampMode = 'http500';
    expect((await admin.call('POST', '/api/watch/connectors/boamp/run')).json().error).toMatch(/HTTP 500/);
    expect((await admin.call('GET', '/api/watch/notices')).json().length).toBe(2);
    boampMode = 'where400';
    calls.length = 0;
    boampRecords = [rec('26-100200', 'Travaux de carrelage et faïence – crèche')];
    const r2 = (await admin.call('POST', '/api/watch/connectors/boamp/run')).json();
    expect(r2).toMatchObject({ status: 'connecte', created: 1 });   // repli sans filtre serveur si un champ a été renommé
    expect(calls[1]).not.toContain('where=');
    boampMode = 'ok';
  });

  it('normalisation tolérante aux variantes de champs, score jamais présenté comme probabilité', () => {
    const n = normalizeBoamp({ id: 'X1', intitule: 'Peinture', nom_acheteur: 'OPH', date_parution: '2026-10-01', code_departement_prestation: '92' })!;
    expect(n).toMatchObject({ source_id: 'X1', title: 'Peinture', buyer: 'OPH', departments: ['92'] });
    const s = scoreNotice({ ...n, deadline: null, amount: null }, { references: [], qualifications: '', minAmount: null, maxAmount: null });
    expect(s.score).toBeLessThanOrEqual(100);
    expect(JSON.stringify(s)).not.toMatch(/probabilit/i);
  });

  it('annonce → dossier AO ; actions de suivi', async () => {
    const n = (await admin.call('GET', '/api/watch/notices')).json()[0];
    const t = (await admin.call('POST', `/api/watch/notices/${n.id}/to-tender`)).json();
    const tender = (await admin.call('GET', `/api/tenders/${t.tender_id}`)).json();
    expect(tender).toMatchObject({ status: 'a_etudier', source: 'boamp', department: '92' });
    expect((await admin.call('GET', '/api/watch/notices?status=converti')).json().length).toBe(1);
    for (const st of ['a_chiffrer', 'en_preparation', 'abandonne']) expect((await admin.call('PATCH', `/api/tenders/${t.tender_id}/status`, { status: st })).statusCode).toBe(200);
  });
});

describe('Mémoire technique (test 4)', () => {
  it('uniquement des données validées ; rubriques vides signalées « À compléter »', async () => {
    const t = (await admin.call('POST', '/api/tenders', { title: 'Réhabilitation logements (fictif)', buyer: 'Bailleur Exemple' })).json();
    await admin.call('PUT', '/api/watch/profile', { presentation: 'Entreprise générale du bâtiment basée à Clichy.', workforce: '6 salariés', methodology: 'Phasage par logement, protection systématique.' });
    await admin.call('POST', '/api/watch/references', { title: 'Peinture de 40 logements', client: 'OPH Exemple', year: 2025, amount_ht: '85000', trades: ['PEIN'], validated: true });
    await admin.call('POST', '/api/watch/references', { title: 'Référence non vérifiée XYZ', validated: false });
    const ap = (await admin.call('POST', `/api/watch/tenders/${t.id}/memoire`, { format: 'apercu' })).json();
    expect(ap.missing).toEqual(expect.arrayContaining(['3. Moyens matériels', '4. Qualifications et certifications', '9. Planning prévisionnel']));
    expect(ap.missing).not.toContain('5. Références de travaux');
    const docx = (await admin.call('POST', `/api/watch/tenders/${t.id}/memoire`, { format: 'docx', specific: 'Intervention en site occupé.' })).rawPayload;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const text = xml.replace(/<[^>]+>/g, '');
    expect(text).toContain('Peinture de 40 logements');
    expect(text).not.toContain('Référence non vérifiée XYZ');
    expect(text).toContain('6 salariés');
    expect(text).toContain('[À COMPLÉTER : matériel détenu ou loué');
    const pdf = await pdfText((await admin.call('POST', `/api/watch/tenders/${t.id}/memoire`, { format: 'pdf' })).rawPayload);
    expect(pdf).toContain('MÉMOIRE TECHNIQUE');
    expect(pdf).toContain('Tableau de conformité');
  });
});

describe('Comparateur fournisseurs (tests 5, 6, 7, 9, 10)', () => {
  let supA: string, supB: string, supC: string;
  it('import de catalogues : historique, statut de prix, alerte de hausse', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Tarif');
    ws.addRow(['Fournisseur', 'Ref', 'Désignation', 'Marque', 'Clé équivalence', 'Unité', 'Quantité par conditionnement', 'Conditionnement', 'Prix HT', 'Statut prix', 'Date prix', 'Frais livraison', 'Franco', 'Délai']);
    ws.addRow(['Négoce A (fictif)', 'BA13-A', 'Plaque de plâtre BA13 2500x1200', 'MarqueX', 'BA13-2500x1200', 'u', 1, 'plaque', 6.9, 'negocie', today, 45, 300, 2]);
    ws.addRow(['Négoce B (fictif)', 'P-BA13', 'Plaque plâtre standard 12,5 mm 2,50 x 1,20', 'MarqueY', 'BA13-2500x1200', 'u', 50, 'palette de 50', 330, 'pro', today, 0, null, 5]);
    ws.addRow(['Négoce C (fictif)', 'BA13-HYD', 'Plaque BA13 hydrofuge 2500x1200', 'MarqueX', 'BA13H-2500x1200', 'u', 1, 'plaque', 5.5, 'catalogue', today, 0, null, 1]);
    ws.addRow(['Négoce D (fictif)', 'OLD', 'Plaque BA13 2500x1200', 'MarqueZ', 'BA13-2500x1200', 'u', 1, 'plaque', 4.9, 'catalogue', '2025-01-15', 0, null, 3]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const b = '----c';
    const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="tarifs.xlsx"\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--\r\n`)]);
    const r = await ctx.app.inject({ method: 'POST', url: '/api/comparator/import?dryRun=0', headers: { ...admin.headers, 'content-type': `multipart/form-data; boundary=${b}` }, payload: body });
    expect(r.json()).toMatchObject({ committed: true, created: 4, errorCount: 0 });
    const sups = (await admin.call('GET', '/api/purchases/suppliers')).json();
    [supA, supB, supC] = ['Négoce A (fictif)', 'Négoce B (fictif)', 'Négoce C (fictif)'].map((n) => sups.find((s: { name: string }) => s.name === n).id);
    // Nouveau tarif du négoce A, en hausse de 10 % → alerte, ancien prix conservé
    const up = (await admin.call('POST', '/api/comparator/offers', { supplier_id: supA, supplier_ref: 'BA13-A', designation: 'Plaque de plâtre BA13 2500x1200', spec_key: 'BA13-2500x1200', unit_code: 'u', pack_qty: '1', unit_price: '7.59', price_status: 'negocie', price_date: today, delivery_fee: '45', free_delivery_from: '300' })).json();
    expect(up.price_alert).toMatchObject({ increase_pct: '10.0' });
    expect((await admin.call('GET', `/api/purchases/prices?supplier_id=${supA}`)).json().length).toBe(2);
  });

  it('comparaison : uniquement les produits réellement équivalents ; prix ancien jamais « vérifié » ; conditionnement et livraison', async () => {
    const c = (await admin.call('POST', '/api/comparator/compare', { spec_key: 'BA13-2500x1200', quantity: '40', waste_pct: '5', planned_unit_cost: '6.50' })).json();
    // Besoin 42 plaques. A : 42 × 7,59 = 318,78 (franco ≥ 300 → livraison 0). B : 1 palette de 50 = 330. D : prix de 2025 → périmé.
    const by = Object.fromEntries(c.rows.map((r: { offer: { supplier_name: string } }) => [r.offer.supplier_name, r]));
    expect(by['Négoce A (fictif)']).toMatchObject({ need: '42', packs: '42', goods_ht: '318.78', delivery_ht: '0.00', total_ht: '318.78', vs_planned: '45.78' });
    expect(by['Négoce B (fictif)']).toMatchObject({ packs: '1', bought: '50', surplus: '8', total_ht: '330.00' });
    expect(by['Négoce D (fictif)'].verification.state).toBe('perime');
    expect(c.rows.some((r: { offer: { supplier_name: string } }) => r.offer.supplier_name === 'Négoce C (fictif)')).toBe(false); // hydrofuge ≠ standard
    expect(c.cheapest_id).toBe(by['Négoce A (fictif)'].offer.id);                                   // D (4,90 €) écarté car non actualisé
    expect(c.cheapest_id).not.toBe(by['Négoce D (fictif)'].offer.id);
    void supB; void supC;
  });

  it('livraison payante sous le franco', async () => {
    const c = (await admin.call('POST', '/api/comparator/compare', { spec_key: 'BA13-2500x1200', quantity: '10', waste_pct: '0' })).json();
    const a = c.rows.find((r: { offer: { supplier_name: string } }) => r.offer.supplier_name === 'Négoce A (fictif)');
    expect(a).toMatchObject({ goods_ht: '75.90', delivery_ht: '45.00', total_ht: '120.90' });
  });

  it('commande depuis le comparateur : brouillon uniquement, envoi = validation humaine (test 10)', async () => {
    const offer = (await admin.call('GET', '/api/comparator/search?q=BA13-A')).json()[0];
    const r = (await admin.call('POST', '/api/comparator/to-order', { offer_id: offer.id, packs: '42' })).json();
    expect(r.status).toBe('brouillon');
    const po = (await admin.call('GET', `/api/purchases/orders/${r.po_id}`)).json();
    expect(po).toMatchObject({ status: 'brouillon', total_ht: '318.78' });
    expect((await admin.call('POST', `/api/purchases/orders/${r.po_id}/send`, {})).statusCode).toBe(400);
  });

  it('mise à jour d\'un prix de référence : action explicite, ancien prix historisé, devis existants intacts', async () => {
    const it = (await admin.call('POST', '/api/prices', { code: 'CLOI-BA13', trade_code: 'CLOI', designation: 'Cloison BA13', unit_code: 'm²', components: [{ kind: 'materiau', designation: 'Plaque', quantity: '0.7', unit_cost: '6' }, { kind: 'main_oeuvre', quantity: '0.5' }] })).json();
    const offer = (await admin.call('GET', '/api/comparator/search?q=BA13-A')).json()[0];
    const r = (await admin.call('POST', '/api/comparator/apply-to-library', { offer_id: offer.id, item_id: it.id, component_index: 0 })).json();
    expect(r).toMatchObject({ previous_unit_cost: '6', new_unit_cost: '7.5900' });
    const h = (await admin.call('GET', `/api/prices/${it.id}`)).json().history;
    expect(h.length).toBe(2);
    expect((await cond.call('POST', '/api/comparator/apply-to-library', { offer_id: offer.id, item_id: it.id, component_index: 0 })).statusCode).toBe(403);
  });

  it('connecteurs fournisseurs : statut explicite, aucun accès prétendu', async () => {
    const cs = (await admin.call('GET', '/api/watch/connectors')).json();
    for (const code of ['cedeo', 'pdb', 'sfic', 'pointp']) expect(cs.find((c: { code: string }) => c.code === code)).toMatchObject({ status: 'import_disponible', access_mode: 'import_fichier' });
    expect(cs.find((c: { code: string }) => c.code === 'place').status).toBe('acces_non_disponible');
  });

  it('identifiants de connecteur chiffrés, jamais renvoyés', async () => {
    process.env.CONNECTOR_KEY = 'cle-de-test-suffisamment-longue-0123456789';
    const enc = encryptSecret('{"username":"x","password":"secret"}');
    expect(enc).not.toContain('secret');
    expect(decryptSecret(enc)).toContain('secret');
    await admin.call('PATCH', '/api/watch/connectors/cedeo', { username: 'compte@nivard.fr', password: 'MotDePasse!' });
    const raw = JSON.stringify((await admin.call('GET', '/api/watch/connectors')).json());
    expect(raw).not.toContain('MotDePasse');
    expect(raw).not.toContain('secret_enc');
    expect((await admin.call('GET', '/api/watch/connectors')).json().find((c: { code: string }) => c.code === 'cedeo').has_secret).toBe(true);
  });
});

describe('Documents de chantier, DOE, tableau de bord', () => {
  let siteId: string, quoteId: string, versionId: string;
  it('PV de réception, liste de réserves, compte rendu', async () => {
    ({ siteId, quoteId, versionId } = await acceptedQuoteSite(admin));
    await admin.call('POST', `/api/sites/${siteId}/entries`, { kind: 'reserve', title: 'Reprise peinture couloir', location: 'Couloir R+1' });
    const cr = (await admin.call('POST', `/api/sites/${siteId}/entries`, { kind: 'compte_rendu', title: 'Réunion de chantier n°3', body: 'Avancement conforme au planning.' })).json();
    const pv = await pdfText((await admin.call('GET', `/api/docs/sites/${siteId}/pv-reception.pdf`)).rawPayload);
    expect(pv).toContain('PROCÈS-VERBAL DE RÉCEPTION');
    expect(pv).toContain('Reprise peinture couloir');
    expect(pv).toContain('garantie décennale');
    expect(await pdfText((await admin.call('GET', `/api/docs/sites/${siteId}/reserves.pdf`)).rawPayload)).toContain('LISTE DES RÉSERVES');
    expect(await pdfText((await admin.call('GET', `/api/docs/sites/${siteId}/entries/${cr.id}.pdf`)).rawPayload)).toContain('Réunion de chantier n°3');
  });

  it('DOE : page de garde, sommaire paginé, PDF fusionnés, photos ; formats non intégrables signalés', async () => {
    const pdfDoc = await PDFDocument.create(); pdfDoc.addPage(); pdfDoc.addPage();
    const fiche = Buffer.from(await pdfDoc.save());
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const up = (fields: Record<string, string>, name: string, buf: Buffer) => {
      const b = '----d';
      const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      return ctx.app.inject({ method: 'POST', url: `/api/sites/${siteId}/entries`, headers: { ...admin.headers, 'content-type': `multipart/form-data; boundary=${b}` },
        payload: Buffer.concat([...parts, Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--\r\n`)]) });
    };
    expect((await up({ kind: 'document', title: 'Fiche technique peinture', doc_category: 'fiche technique', include_doe: 'true' }, 'ft.pdf', fiche)).statusCode).toBe(200);
    await up({ kind: 'photo', title: 'Photo après travaux', phase: 'apres', include_doe: 'true' }, 'apres.png', png);
    const zip = new JSZip(); zip.file('a.txt', 'x');
    await up({ kind: 'document', title: 'Plans DWG (archive)', doc_category: 'plan', include_doe: 'true' }, 'plans.zip', Buffer.from(await zip.generateAsync({ type: 'nodebuffer' })));
    await up({ kind: 'document', title: 'Document interne non DOE', doc_category: 'divers' }, 'interne.pdf', fiche);
    const r = await admin.call('GET', `/api/docs/sites/${siteId}/doe.pdf`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-doe-missing']).toBe('1');
    const doe = await PDFDocument.load(r.rawPayload);
    // garde + sommaire + PV (≥1) + réserves (1) + fiche (2) + photo (1)
    expect(doe.getPageCount()).toBeGreaterThanOrEqual(7);
    const t = await pdfText(r.rawPayload);
    expect(t).toContain('SOMMAIRE');
    expect(t).toContain('Fiche technique peinture');
    expect(t).toContain('Format non intégrable');
    expect(t).not.toContain('Document interne non DOE');
  });

  it('feuille de chiffrage interne réservée aux rôles autorisés', async () => {
    expect((await admin.call('GET', `/api/docs/quotes/${quoteId}/versions/${versionId}/costing.pdf`)).statusCode).toBe(200);
    expect((await cond.call('GET', `/api/docs/quotes/${quoteId}/versions/${versionId}/costing.pdf`)).statusCode).toBe(403);
  });

  it('tableau de bord : signé, facturé (HT/TVA/TTC) et encaissé distingués ; filtres ; financier masqué au conducteur', async () => {
    await ctx.db.query(`UPDATE company_settings SET vat_number='FR00732829320'`);
    await ctx.db.query(`UPDATE client SET address_line1='1 rue X', city='Clichy'`);
    const dep = (await admin.call('POST', '/api/invoices/deposit', { quote_id: quoteId })).json().id;
    await admin.call('POST', `/api/invoices/${dep}/validate`);
    await admin.call('POST', `/api/invoices/${dep}/payments`, { paid_on: today, amount: '300', method: 'virement' });
    const d = (await admin.call('GET', '/api/dashboard')).json();
    expect(d.signed).toMatchObject({ ht: '2000.00', n: 1 });
    expect(d.invoiced).toMatchObject({ ht: '600.00', vat: '60.00', ttc: '660.00' });
    expect(d.cashed.ttc).toBe('300.00');
    expect(d.unpaid).toMatchObject({ n: 1, amount: '360.00' });
    expect(d.site_finance.find((s: { id: string }) => s.id === siteId).sale).toBe('2000.00');
    expect(d.monthly.length).toBe(12);
    const f = (await admin.call('GET', `/api/dashboard?site_id=${siteId}`)).json();
    expect(f.invoiced.ht).toBe('600.00');
    const other = (await admin.call('GET', `/api/dashboard?client_id=00000000-0000-0000-0000-000000000000`)).json();
    expect(other.invoiced.ht).toBe('0');
    const dc = (await cond.call('GET', '/api/dashboard')).json();
    expect(dc.finance_visible).toBe(false);
    expect(dc.invoiced).toBeUndefined();
    expect(dc.sites).toBeDefined();
  });
});
