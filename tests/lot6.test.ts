import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { createHash } from 'node:crypto';
import { setup, createUser, loginAs, seedCompany, type Ctx } from './helpers.js';

let ctx: Ctx;
type Client = Awaited<ReturnType<typeof loginAs>>;
let adm: Client, cond: Client;
let tenderId: string, importId: string, cctpDocId: string;
let dpgfBuf: Buffer;

function upload(c: Client, url: string, file: { name: string; buf: Buffer }, fields: Record<string, string> = {}) {
  const b = '----dpgf';
  const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  const body = Buffer.concat([...parts, Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.buf, Buffer.from(`\r\n--${b}--\r\n`)]);
  return ctx.app.inject({ method: 'POST', url, headers: { ...c.headers, 'content-type': `multipart/form-data; boundary=${b}` }, payload: body });
}

/** DPGF fictif réaliste : page de garde, en-tête en ligne 4, titres, formules, unités variées. */
async function makeDpgf(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Page de garde').addRow(['MAIRIE EXEMPLE – Rénovation école (dossier fictif)']);
  const ws = wb.addWorksheet('DPGF Lot 08');
  ws.addRow(['DPGF – Lot 08 Peinture (fictif)']);
  ws.addRow(['Entreprise :']);
  ws.addRow([]);
  ws.addRow(['N°', 'Désignation des ouvrages', 'U', 'Qté', 'P.U. HT', 'Montant HT']);      // ligne 4
  ws.addRow(['1', 'PEINTURE INTÉRIEURE']);                                                     // 5
  ws.addRow(['1.1', 'Peinture acrylique sur murs, deux couches', 'm2', 245.5, null, null]);   // 6
  ws.addRow(['1.2', 'Plinthes bois peintes', 'm', 88, null, { formula: 'D7*E7' }]);           // 7  (formule existante)
  ws.addRow(['1.3', 'Lasure sur menuiseries', 'U', 12, null, null]);                          // 8
  ws.addRow(['1.4', 'Traitement des fissures', 'ml', null, null, null]);                      // 9  (quantité absente)
  ws.addRow(['1.5', 'Ouvrage introuvable xyz', 'bidule', 3, 50, 151]);                        // 10 (unité inconnue, total faux, PU déjà saisi)
  ws.addRow(['', 'Sous-total 1', '', null, null, { formula: 'SUM(F6:F10)' }]);               // 11
  ws.addRow(['2', 'NETTOYAGE']);                                                               // 12
  ws.addRow(['2.1', 'Nettoyage de fin de chantier', 'ens', 1, null, null]);                   // 13
  ws.addRow(['', 'TOTAL HT', '', null, null, { formula: 'F11+F13' }]);                       // 14
  ws.getColumn(2).width = 50;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function pdf(pages: string[]): Promise<Buffer> {
  return new Promise((res) => {
    const d = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    d.on('data', (c: Buffer) => chunks.push(c)); d.on('end', () => res(Buffer.concat(chunks)));
    pages.forEach((p, i) => { if (i) d.addPage(); d.fontSize(10).text(p, { width: 480 }); });
    d.end();
  });
}
function scannedPdf(): Promise<Buffer> {
  return new Promise((res) => {
    const d = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    d.on('data', (c: Buffer) => chunks.push(c)); d.on('end', () => res(Buffer.concat(chunks)));
    d.rect(50, 50, 400, 600).fill('#999'); d.end();
  });
}

const CCTP = [
  'CCTP – LOT 08 PEINTURE (document fictif)\n1 PEINTURE INTÉRIEURE\nGénéralités applicables au lot.\n1.1 Peinture des murs\nLa peinture sera de type acrylique velours, marque au choix ou techniquement équivalent. Classement A+ exigé. Les travaux se dérouleront en site occupé pendant les vacances scolaires. Prix au m².\n1.2 Plinthes bois\nPlinthes en bois à peindre, fourniture et pose. Non compris : dépose des anciennes plinthes, à la charge du lot 02.',
  '1.3 Lasure des menuiseries\nLasure microporeuse deux couches sur menuiseries bois. Ouvrage compté à l\'unité.\n2 NETTOYAGE\n2.1 Nettoyage de fin de chantier\nNettoyage complet des locaux avant réception.\n2.2 Protection des sols\nProtection des sols par polyane et carton pendant toute la durée des travaux de peinture, y compris dépose en fin de travaux.',
];
const RC = [
  'RÈGLEMENT DE LA CONSULTATION (fictif)\nObjet de la consultation : travaux de rénovation de l\'école Exemple, lot 08 peinture.\nLa date limite de réception des offres est fixée au 15/12/2026 à 12h00.\nUne visite sur site est obligatoire ; une attestation de visite sera remise.',
  'Critères d\'attribution : Prix des prestations 60 % ; Valeur technique 40 %.\nPièces de la candidature : DC1, DC2, extrait Kbis, attestation d\'assurance décennale, certificat Qualibat.\nPièces de l\'offre : acte d\'engagement, DPGF, mémoire technique.\nLe délai d\'exécution est de 6 semaines.\nPénalités de retard : 1/1000 du montant du marché par jour calendaire.\nUne retenue de garantie de 5 % sera appliquée. Délai de paiement de 30 jours.\nLe lot 01 comprend le désamiantage des faux plafonds.',
];

beforeAll(async () => {
  ctx = await setup();
  await createUser(ctx.db, 'adm@test.fr', 'administratif');
  await createUser(ctx.db, 'cond@test.fr', 'conducteur');
  adm = await loginAs(ctx.app, 'adm@test.fr');
  cond = await loginAs(ctx.app, 'cond@test.fr');
  await seedCompany(ctx.db);
  await adm.call('POST', '/api/prices', { code: 'PEIN-MUR', trade_code: 'PEIN', designation: 'Peinture acrylique murs deux couches', unit_code: 'm²', public_price_ht: '14.50',
    components: [{ kind: 'materiau', quantity: '0.3', unit_cost: '7' }, { kind: 'main_oeuvre', quantity: '0.18', unit_cost: null }] });
  await adm.call('POST', '/api/prices', { code: 'PEIN-PLI', trade_code: 'PEIN', designation: 'Plinthe bois à peindre', unit_code: 'ml', components: [{ kind: 'materiau', quantity: '1.05', unit_cost: '3' }, { kind: 'main_oeuvre', quantity: '0.1' }] });
  await adm.call('POST', '/api/prices', { code: 'NETT-FIN', trade_code: 'NETT', designation: 'Nettoyage fin de chantier', unit_code: 'ens', components: [{ kind: 'main_oeuvre', quantity: '7' }] });
  tenderId = (await adm.call('POST', '/api/tenders', { title: 'École Exemple – Lot 08 peinture (fictif)', buyer: 'Mairie Exemple', department: '92' })).json().id;
  dpgfBuf = await makeDpgf();
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('Import DPGF (scénario 10)', () => {
  it('fichier non xlsx refusé ; tableau introuvable signalé', async () => {
    expect((await upload(adm, '/api/dpgf/import', { name: 'x.pdf', buf: Buffer.from('%PDF-1.4') })).statusCode).toBe(400);
    const wb = new ExcelJS.Workbook(); wb.addWorksheet('A').addRow(['Rien', 'ici']);
    const r = await upload(adm, '/api/dpgf/import', { name: 'vide.xlsx', buf: Buffer.from(await wb.xlsx.writeBuffer()) });
    expect(r.json().error).toMatch(/Aucun tableau de prix reconnu/);
  });

  it('détection de l\'en-tête, des colonnes, des titres et des lignes de total', async () => {
    const r = await upload(adm, '/api/dpgf/import', { name: 'DPGF-lot08.xlsx', buf: dpgfBuf }, { tender_id: tenderId, template: 'marche_public' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ sheets: ['DPGF Lot 08'], ignored_sheets: ['Page de garde'], items: 6 });
    importId = r.json().id;
    const d = (await adm.call('GET', `/api/dpgf/${importId}`)).json();
    expect(d.sheets[0]).toMatchObject({ header_row: 4, columns: { code: 1, designation: 2, unit: 3, quantity: 4, unit_price: 5, total: 6 } });
    const kinds = d.lines.map((l: { row_number: number; kind: string }) => `${l.row_number}:${l.kind}`);
    expect(kinds).toEqual(['5:section', '6:item', '7:item', '8:item', '9:item', '10:item', '11:total', '12:section', '13:item', '14:total']);
  });

  it('propositions de la bibliothèque (prix marché public), unités normalisées, alertes justes', async () => {
    const d = (await adm.call('GET', `/api/dpgf/${importId}`)).json();
    const L = (row: number) => d.lines.find((l: { row_number: number }) => l.row_number === row);
    expect(L(6)).toMatchObject({ unit_code: 'm²', item_code: 'PEIN-MUR', unit_price: '14.5000', price_source: 'bibliotheque' });
    expect(L(7).unit_code).toBe('ml');
    expect(L(7).alerts).toContain('unite_a_verifier');               // « m » interprété en ml : à confirmer
    expect(L(8).alerts).toContain('sans_prix');                     // pas d'ouvrage « lasure » : jamais de prix inventé
    expect(L(9).alerts).toEqual(expect.arrayContaining(['quantite_absente', 'sans_prix']));
    expect(L(10).alerts).toEqual(expect.arrayContaining(['unite_inconnue', 'total_incoherent']));
    expect(L(10)).toMatchObject({ price_source: 'fichier', unit_price: '50.0000' });
    expect(L(13).item_code).toBe('NETT-FIN');
    expect(d.alert_counts.sans_prix).toBe(2);
  });

  it('validation manuelle : quantité et prix requis, choix d\'un ouvrage, prix saisi à la main', async () => {
    const d = (await adm.call('GET', `/api/dpgf/${importId}`)).json();
    const L = (row: number) => d.lines.find((l: { row_number: number }) => l.row_number === row);
    expect((await adm.call('PATCH', `/api/dpgf/${importId}/lines/${L(9).id}`, { validated: true })).statusCode).toBe(400);
    await adm.call('PATCH', `/api/dpgf/${importId}/lines/${L(9).id}`, { quantity: '35', unit_price: '18' });
    const pli = (await adm.call('GET', '/api/prices?q=PEIN-PLI')).json().rows[0].id;
    await adm.call('PATCH', `/api/dpgf/${importId}/lines/${L(7).id}`, { price_item_id: pli, unit_code: 'ml' });
    await adm.call('PATCH', `/api/dpgf/${importId}/lines/${L(8).id}`, { unit_price: '42' });
    await adm.call('PATCH', `/api/dpgf/${importId}/lines/${L(10).id}`, { unit_code: 'u' });
    const v = (await adm.call('POST', `/api/dpgf/${importId}/validate-lines`)).json();
    expect(v.validated).toBe(6);
    const after = (await adm.call('GET', `/api/dpgf/${importId}`)).json();
    expect(after.lines.filter((l: { kind: string; validated: boolean }) => l.kind === 'item' && !l.validated).length).toBe(0);
    expect(Number(after.summary.total_ht)).toBeGreaterThan(0);
    expect(after.summary.margin_pct).not.toBeNull();
    expect(Number(after.summary.cost_coverage_pct)).toBeLessThan(100);  // lignes à prix manuel : coût inconnu
  });

  it('le conducteur ne peut pas chiffrer', async () => {
    const d = (await adm.call('GET', `/api/dpgf/${importId}`)).json();
    expect((await cond.call('PATCH', `/api/dpgf/${importId}/lines/${d.lines[1].id}`, { unit_price: '1' })).statusCode).toBe(403);
    expect(JSON.stringify((await cond.call('GET', `/api/dpgf/${importId}`)).json())).not.toContain('cost_by_kind');
  });

  it('export : copie complétée, original intact, formules et feuilles conservées ; puis réimport', async () => {
    const shaBefore = createHash('sha256').update(dpgfBuf).digest('hex');
    const e = (await adm.call('POST', `/api/dpgf/${importId}/export`)).json();
    expect(e).toMatchObject({ version: 1, name: 'DPGF-lot08-NIVARD-v1.xlsx' });
    const orig = (await adm.call('GET', `/api/dpgf/${importId}/original`)).rawPayload;
    expect(createHash('sha256').update(orig).digest('hex')).toBe(shaBefore);
    const out = (await adm.call('GET', `/api/dpgf/${importId}/exports/${e.id}`)).rawPayload;
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(out as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Page de garde', 'DPGF Lot 08']);
    const ws = wb.getWorksheet('DPGF Lot 08')!;
    expect(ws.getCell('E6').value).toBe(14.5);
    expect(ws.getCell('F6').formula).toBe('D6*E6');                 // total vide → formule ajoutée
    expect(ws.getCell('F7').formula).toBe('D7*E7');                 // formule d'origine conservée
    expect(ws.getCell('F11').formula).toBe('SUM(F6:F10)');          // sous-total d'origine conservé
    expect(ws.getCell('F14').formula).toBe('F11+F13');
    expect(ws.getCell('D9').value).toBeNull();                      // quantité du maître d'ouvrage jamais modifiée
    expect(ws.getCell('A1').value).toBe('DPGF – Lot 08 Peinture (fictif)');
    // Réimport du fichier complété : les prix sont relus depuis le fichier
    const r = await upload(adm, '/api/dpgf/import', { name: 'DPGF-lot08-NIVARD-v1.xlsx', buf: out });
    const d2 = (await adm.call('GET', `/api/dpgf/${r.json().id}`)).json();
    const l6 = d2.lines.find((l: { row_number: number }) => l.row_number === 6);
    expect(l6).toMatchObject({ source_unit_price: '14.5000', unit_price: '14.5000', price_source: 'fichier' });
    // Deuxième export → version 2, la v1 reste disponible
    expect((await adm.call('POST', `/api/dpgf/${importId}/export`)).json().version).toBe(2);
  });

  it('tableau de contrôle Excel', async () => {
    const r = await adm.call('GET', `/api/dpgf/${importId}/control.xlsx`);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.rawPayload as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Contrôle')!;
    expect(ws.getCell('A2').value).toBe('DPGF Lot 08!L6');
    expect(ws.rowCount).toBe(7);
  });
});

describe('CCTP et règlement de consultation', () => {
  it('CCTP PDF : articles avec page, faits extraits (matériaux, performances, contraintes, exclusions)', async () => {
    const r = await upload(adm, `/api/tenders/${tenderId}/documents`, { name: 'CCTP-lot08.pdf', buf: await pdf(CCTP) }, { doc_type: 'CCTP' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ text_status: 'ok', pages: 2 });
    cctpDocId = r.json().id;
    const d = (await adm.call('GET', `/api/tenders/${tenderId}/documents/${cctpDocId}`)).json();
    expect(d.articles.map((a: { number: string }) => a.number)).toEqual(['1', '1.1', '1.2', '1.3', '2', '2.1', '2.2']);
    const a11 = d.articles.find((a: { number: string }) => a.number === '1.1');
    expect(a11.page).toBe(1);
    expect(a11.facts.materiaux.join(' ')).toMatch(/équivalent/);
    expect(a11.facts.performances.join(' ')).toMatch(/A\+/);
    expect(a11.facts.contraintes.join(' ')).toMatch(/site occupé/);
    expect(a11.facts.unite).toEqual(['m²']);
    expect(d.articles.find((a: { number: string }) => a.number === '1.2').facts.exclusions.join(' ')).toMatch(/Non compris/);
    expect(d.articles.find((a: { number: string }) => a.number === '2.1').page).toBe(2);
  });

  it('rapprochement DPGF ↔ CCTP : lignes sans article, articles oubliés au DPGF', async () => {
    const r = (await adm.call('POST', `/api/dpgf/${importId}/link-cctp`, { document_id: cctpDocId })).json();
    expect(r.linked).toBe(4);
    expect(r.unlinked).toEqual(['1.4 Traitement des fissures', '1.5 Ouvrage introuvable xyz']);
    expect(r.orphans.map((o: { article: string }) => o.article)).toEqual(['2.2 Protection des sols']);
    expect(r.issues.some((i: { issues: string[] }) => i.issues.join(' ').includes('exclusions'))).toBe(true);
    const d = (await adm.call('GET', `/api/dpgf/${importId}`)).json();
    expect(d.lines.find((l: { row_number: number }) => l.row_number === 10).alerts).toContain('sans_cctp');
  });

  it('RC : échéance, visite, critères, pièces, pénalités, hors périmètre — avec la page ; fiche AO pré-remplie', async () => {
    const r = await upload(adm, `/api/tenders/${tenderId}/documents`, { name: 'RC.pdf', buf: await pdf(RC) }, { doc_type: 'RC' });
    const a = r.json().analysis;
    expect(a.deadline).toMatchObject({ value: '15/12/2026 à 12h00', page: 1, status: 'trouve' });
    expect(a.visit).toMatchObject({ value: 'Obligatoire', page: 1 });
    expect(a.criteria.map((c: { value: string }) => c.value)).toEqual(['Prix des prestations : 60 %', 'Valeur technique : 40 %']);
    const docs = a.documents.filter((x: { status: string }) => x.status === 'trouve').map((x: { label: string }) => x.label);
    expect(docs).toEqual(expect.arrayContaining(['DC1 (lettre de candidature)', 'DC2 (déclaration du candidat)', 'Extrait Kbis', 'Attestation d\'assurance décennale', 'Mémoire technique', 'Acte d\'engagement', 'Attestation de visite']));
    expect(a.documents.find((x: { label: string }) => x.label === 'DUME').status).toBe('a_verifier');
    expect(a.penalties.page).toBe(2);
    expect(a.retention.value).toMatch(/5 %/);
    expect(a.out_of_scope.map((x: { label: string }) => x.label)).toContain('Désamiantage / retrait d\'amiante');
    expect(a.variants.status).toBe('a_verifier');            // non mentionné → à vérifier, jamais inventé
    const t = (await adm.call('GET', `/api/tenders/${tenderId}`)).json();
    expect(new Date(t.deadline).toISOString()).toBe('2026-12-15T11:00:00.000Z');
    expect(t.visit_info).toBe('Obligatoire (RC p.1)');
    expect(t.checklist.find((c: { key: string }) => c.key === 'visit')).toMatchObject({ required: true, done: false });
    await adm.call('PATCH', `/api/tenders/${tenderId}/checklist`, { key: 'visit', done: true });
    expect((await adm.call('GET', `/api/tenders/${tenderId}`)).json().checklist.find((c: { key: string }) => c.key === 'visit').done).toBe(true);
  });

  it('PDF scanné sans texte : signalé, aucune analyse inventée', async () => {
    const r = (await upload(adm, `/api/tenders/${tenderId}/documents`, { name: 'scan.pdf', buf: await scannedPdf() }, { doc_type: 'RC' })).json();
    expect(r).toMatchObject({ text_status: 'vide', analysis: null });
  });

  it('dépôt : jamais automatique, confirmation explicite de l\'utilisateur', async () => {
    expect((await adm.call('PATCH', `/api/tenders/${tenderId}/status`, { status: 'depose' })).statusCode).toBe(400);
    expect((await adm.call('PATCH', `/api/tenders/${tenderId}/status`, { status: 'depose', confirm_submitted: true })).statusCode).toBe(200);
  });

  it('DPGF chiffré → devis (lots, codes article, déboursés)', async () => {
    const c = (await adm.call('POST', '/api/clients', { kind: 'collectivite', name: 'Mairie Exemple (fictive)' })).json().id;
    const r = (await adm.call('POST', `/api/dpgf/${importId}/to-quote`, { client_id: c, title: 'École Exemple – Lot 08' })).json();
    const q = (await adm.call('GET', `/api/quotes/${r.quote_id}`)).json();
    expect(q.template).toBe('marche_public');
    const v = (await adm.call('GET', `/api/quotes/${r.quote_id}/versions/${q.versions[0].id}`)).json();
    expect(v.lines.filter((l: { line_type: string }) => l.line_type === 'section').map((l: { designation: string }) => l.designation)).toEqual(['PEINTURE INTÉRIEURE', 'NETTOYAGE']);
    expect(v.lines.filter((l: { line_type: string }) => l.line_type === 'item').length).toBe(6);
    expect(v.lines[1]).toMatchObject({ code: '1.1', unit_price: '14.5000' });
    expect(v.lines[1].unit_cost).not.toBeNull();       // déboursé de l'ouvrage conservé
    expect(v.totals.total_cost).toBeNull();            // marge globale non affichée : certaines lignes n'ont pas de coût connu
    expect((await adm.call('GET', `/api/tenders/${tenderId}`)).json().quote_number).toBe(r.number);
  });
});
