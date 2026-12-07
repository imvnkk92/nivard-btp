import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { setup, createUser, loginAs, type Ctx } from './helpers.js';
import { parseCsv } from '../server/src/excel.js';

let ctx: Ctx;
type Client = Awaited<ReturnType<typeof loginAs>>;
let admin: Client, conducteur: Client, lecteur: Client, administratif: Client;

function multipart(filename: string, content: Buffer, mime = 'application/octet-stream') {
  const boundary = '----nivard2';
  return {
    body: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`), content, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
async function upload(c: Client, url: string, filename: string, content: Buffer) {
  const m = multipart(filename, content);
  return ctx.app.inject({ method: 'POST', url, headers: { ...c.headers, 'content-type': m.contentType }, payload: m.body });
}
async function xlsx(sheets: Record<string, (string | number)[][]>) {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) { const ws = wb.addWorksheet(name); rows.forEach((r) => ws.addRow(r)); }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const faience = {
  code: 'carr-fai-01', trade_code: 'CARR', family: 'Faïence', designation: 'Faïence murale 20x20 collée, joints compris', unit_code: 'm²',
  pricing_method: 'marge', source: 'Test', reliability: 'estimation',
  components: [
    { kind: 'materiau', designation: 'Carreau 20x20', unit_code: 'm²', quantity: '1', waste_pct: '10', unit_cost: '20' },
    { kind: 'materiau', designation: 'Colle + joint', quantity: '1', unit_cost: '5' },
    { kind: 'main_oeuvre', designation: 'Carreleur', unit_code: 'h', quantity: '0,8', unit_cost: null },
  ],
};

beforeAll(async () => {
  ctx = await setup();
  await createUser(ctx.db, 'admin@test.fr', 'admin');
  await createUser(ctx.db, 'conducteur@test.fr', 'conducteur');
  await createUser(ctx.db, 'lecture@test.fr', 'consultation');
  await createUser(ctx.db, 'adm@test.fr', 'administratif');
  admin = await loginAs(ctx.app, 'admin@test.fr');
  conducteur = await loginAs(ctx.app, 'conducteur@test.fr');
  lecteur = await loginAs(ctx.app, 'lecture@test.fr');
  administratif = await loginAs(ctx.app, 'adm@test.fr');
  // Paramètres par défaut connus : 45 €/h, FC 5 %, FG 10 %, marge 20 %
  await ctx.db.query(`UPDATE company_settings SET legal_name='TEST', default_hourly_rate=45, default_site_costs_pct=5, default_overhead_pct=10, default_margin_pct=20, min_margin_alert_pct=10`);
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('Clients (scénario 1)', () => {
  let id: string;
  it('création d\'un client avec contrôle SIRET et e-mail', async () => {
    const bad = await administratif.call('POST', '/api/clients', { kind: 'syndic', name: 'Cabinet Test', siret: '12345678901234', email: 'x' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields.map((f: { field: string }) => f.field)).toEqual(expect.arrayContaining(['siret', 'email']));
    const r = await administratif.call('POST', '/api/clients', { kind: 'syndic', name: 'Cabinet Syndic Exemple (fictif)', siret: '732 829 320 00074', email: 'gestion@exemple.fr', postal_code: '92110', city: 'Clichy' });
    expect(r.statusCode).toBe(200);
    id = r.json().id;
    expect(r.json().siret).toBe('73282932000074');
  });
  it('contacts multiples, un seul contact principal', async () => {
    await administratif.call('POST', `/api/clients/${id}/contacts`, { full_name: 'Mme Gestionnaire', is_primary: true });
    await administratif.call('POST', `/api/clients/${id}/contacts`, { full_name: 'M. Comptable', is_primary: true });
    const c = (await administratif.call('GET', `/api/clients/${id}`)).json();
    expect(c.contacts.length).toBe(2);
    expect(c.contacts.filter((x: { is_primary: boolean }) => x.is_primary).map((x: { full_name: string }) => x.full_name)).toEqual(['M. Comptable']);
  });
  it('adresses de chantier réutilisables', async () => {
    await administratif.call('POST', `/api/clients/${id}/addresses`, { label: 'Résidence A', address_line1: '1 rue Exemple', postal_code: '92110', city: 'Clichy', access_notes: 'Digicode 1234' });
    expect((await administratif.call('GET', `/api/clients/${id}`)).json().site_addresses.length).toBe(1);
  });
  it('relance programmée : date obligatoire, visible dans « à faire », puis marquée faite', async () => {
    expect((await administratif.call('POST', `/api/clients/${id}/activities`, { kind: 'relance', body: 'Relancer devis' })).statusCode).toBe(400);
    const today = new Date().toISOString().slice(0, 10);
    const a = (await administratif.call('POST', `/api/clients/${id}/activities`, { kind: 'relance', body: 'Relancer devis ravalement', due_date: today })).json();
    let todo = (await administratif.call('GET', '/api/clients/reminders')).json();
    expect(todo.map((t: { id: string }) => t.id)).toContain(a.id);
    await administratif.call('PATCH', `/api/clients/${id}/activities/${a.id}`, { done: true });
    todo = (await administratif.call('GET', '/api/clients/reminders')).json();
    expect(todo.map((t: { id: string }) => t.id)).not.toContain(a.id);
  });
  it('recherche (nom, ville, contact) et filtre par type', async () => {
    await administratif.call('POST', '/api/clients', { kind: 'particulier', name: 'M. Dupont (fictif)', city: 'Paris' });
    expect((await lecteur.call('GET', '/api/clients?q=comptable')).json().total).toBe(1);
    expect((await lecteur.call('GET', '/api/clients?q=clichy')).json().total).toBe(1);
    expect((await lecteur.call('GET', '/api/clients?kind=particulier')).json().rows[0].name).toBe('M. Dupont (fictif)');
  });
  it('détection de doublons (nom insensible à la casse, SIRET)', async () => {
    expect((await administratif.call('GET', '/api/clients/duplicates?name=cabinet%20syndic%20exemple%20(fictif)')).json().length).toBe(1);
    expect((await administratif.call('GET', '/api/clients/duplicates?siret=73282932000074')).json().length).toBe(1);
  });
  it('consultation : lecture seule', async () => {
    expect((await lecteur.call('POST', '/api/clients', { kind: 'autre', name: 'X' })).statusCode).toBe(403);
    expect((await lecteur.call('PUT', `/api/clients/${id}`, { kind: 'autre', name: 'X' })).statusCode).toBe(403);
  });
  it('pièce jointe : PDF accepté et téléchargé en « attachment », exécutable refusé', async () => {
    const pdf = Buffer.from('%PDF-1.4\n%test\n');
    const up = await upload(administratif, `/api/clients/${id}/attachments`, 'plan.pdf', pdf);
    expect(up.statusCode).toBe(200);
    const dl = await lecteur.call('GET', `/api/clients/${id}/attachments/${up.json().id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    const exe = await upload(administratif, `/api/clients/${id}/attachments`, 'facture.pdf.exe', Buffer.from('MZ\x90\x00binaire'));
    expect(exe.statusCode).toBe(400);
  });
  it('archivage au lieu de suppression', async () => {
    await administratif.call('POST', `/api/clients/${id}/archive`, { archived: true });
    expect((await lecteur.call('GET', '/api/clients?q=syndic')).json().total).toBe(0);
    expect((await lecteur.call('GET', '/api/clients?q=syndic&archived=1')).json().total).toBe(1);
    await administratif.call('POST', `/api/clients/${id}/archive`, { archived: false });
  });
  it('export Excel puis réimport : les doublons sont ignorés, rien n\'est recréé', async () => {
    const ex = await administratif.call('GET', '/api/clients/export.xlsx');
    expect(ex.statusCode).toBe(200);
    const re = await upload(administratif, '/api/clients/import?dryRun=0', 'clients.xlsx', ex.rawPayload);
    expect(re.json().created).toBe(0);
    expect(re.json().skipped.length).toBe(2);
  });
  it('import CSV Excel français (séparateur ;, accents Windows-1252), simulation puis validation', async () => {
    const csv = 'Type;Nom;Code postal;Ville;Contact nom;Contact e-mail\r\nBailleur;Office Habitat Exemple (fictif);92000;Nanterre;Mme Énora;enora@exemple.fr\r\nsyndic;"Syndic ""Les Tilleuls"" (fictif)";75017;Paris;;\r\n';
    const buf = Buffer.from(csv, 'latin1'); // encodage Windows-1252 comme Excel
    const dry = await upload(administratif, '/api/clients/import?dryRun=1', 'clients.csv', buf);
    expect(dry.json()).toMatchObject({ dryRun: true, committed: false, created: 2, errorCount: 0 });
    expect((await lecteur.call('GET', '/api/clients?q=tilleuls')).json().total).toBe(0);
    const ok = await upload(administratif, '/api/clients/import?dryRun=0', 'clients.csv', buf);
    expect(ok.json().committed).toBe(true);
    const c = (await lecteur.call('GET', '/api/clients?q=habitat')).json().rows[0];
    expect(c.main_contact).toBe('Mme Énora');
    expect((await lecteur.call('GET', '/api/clients?q=tilleuls')).json().rows[0].name).toBe('Syndic "Les Tilleuls" (fictif)');
  });
  it('import avec une ligne invalide → rien n\'est enregistré', async () => {
    const buf = await xlsx({ Clients: [['Type', 'Nom', 'E-mail'], ['entreprise', 'Société A (fictive)', 'a@exemple.fr'], ['martien', 'Société B', '']] });
    const r = await upload(administratif, '/api/clients/import?dryRun=0', 'c.xlsx', buf);
    expect(r.json().committed).toBe(false);
    expect(r.json().errors[0]).toMatchObject({ row: '3' });
    expect((await lecteur.call('GET', '/api/clients?q=soci%C3%A9t%C3%A9%20a')).json().total).toBe(0);
  });
  it('fichier .xlsx falsifié refusé', async () => {
    const r = await upload(administratif, '/api/clients/import', 'c.xlsx', Buffer.from('pas un zip'));
    expect(r.statusCode).toBe(400);
  });
});

describe('Bibliothèque de prix et moteur de déboursés (scénario 4)', () => {
  let id: string;
  it('création d\'un ouvrage : calcul complet avec paramètres par défaut, code normalisé', async () => {
    const r = await administratif.call('POST', '/api/prices', faience);
    expect(r.statusCode).toBe(200);
    id = r.json().id;
    // DS = 22 + 5 + 0,8×45 = 63 ; FC 5 % = 3,15 ; FG 10 % = 6,615 ; PR = 72,765 ; PV = 72,765/0,8 = 90,95625
    expect(r.json().result).toMatchObject({ debourse_sec: '63.00', prix_revient: '72.77', prix_vente_ht: '90.96' });
    const item = (await administratif.call('GET', `/api/prices/${id}`)).json();
    expect(item.code).toBe('CARR-FAI-01');
    expect(item.calc_prix_vente).toBe('90.96');
    expect(item.history.length).toBe(1);
  });
  it('code unique (insensible à la casse)', async () => {
    expect((await administratif.call('POST', '/api/prices', faience)).statusCode).toBe(409);
  });
  it('unité ou corps d\'état inconnus → refus clair', async () => {
    const r = await administratif.call('POST', '/api/prices', { ...faience, code: 'X1', unit_code: 'bidule' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/Unité inconnue/);
  });
  it('conducteur et consultation voient le prix de vente mais jamais les coûts', async () => {
    for (const c of [conducteur, lecteur]) {
      const item = (await c.call('GET', `/api/prices/${id}`)).json();
      expect(item.calc_prix_vente).toBe('90.96');
      const s = JSON.stringify(item);
      for (const k of ['calc_debourse_sec', 'calc_prix_revient', 'unit_cost', 'margin_pct', 'history']) expect(s).not.toContain(k);
      const list = (await c.call('GET', '/api/prices')).json();
      expect(JSON.stringify(list)).not.toContain('calc_debourse_sec');
      expect((await c.call('GET', '/api/prices/export.xlsx')).statusCode).toBe(403);
      expect((await c.call('POST', '/api/prices', { ...faience, code: 'Z' })).statusCode).toBe(403);
    }
  });
  it('méthode prix cible sous le coût → enregistré avec alerte vente à perte, filtrable', async () => {
    const r = await administratif.call('POST', '/api/prices', { ...faience, code: 'CARR-PERTE', pricing_method: 'prix_cible', target_price: '60' });
    expect(r.json().result.alerts.map((a: { code: string }) => a.code)).toContain('vente_a_perte');
    const list = (await administratif.call('GET', '/api/prices?alert=vente_a_perte')).json();
    expect(list.rows.map((x: { code: string }) => x.code)).toEqual(['CARR-PERTE']);
  });
  it('modification : historique conservé seulement si le prix change', async () => {
    await administratif.call('PUT', `/api/prices/${id}`, { ...faience, designation: 'Faïence murale 20x20 (libellé modifié)' });
    expect((await administratif.call('GET', `/api/prices/${id}`)).json().history.length).toBe(1);
    await administratif.call('PUT', `/api/prices/${id}`, { ...faience, components: [{ ...faience.components[0], unit_cost: '22' }, ...faience.components.slice(1)] });
    const h = (await administratif.call('GET', `/api/prices/${id}`)).json().history;
    expect(h.length).toBe(2);
    expect(h[0].reason).toBe('modification');
    await expect(ctx.db.query('UPDATE price_history SET prix_vente = 0')).rejects.toThrow();
  });
  it('changement des paramètres par défaut → bibliothèque recalculée et historisée', async () => {
    const s = (await admin.call('GET', '/api/settings')).json();
    const res = await admin.call('PUT', '/api/settings', { ...s, email: '', siret: '', iban: '', bic: '', vat_number: '', default_margin_pct: 25 });
    expect(res.statusCode).toBe(200);
    expect(res.json().ouvrages_recalcules).toBeGreaterThan(0);
    const item = (await administratif.call('GET', `/api/prices/${id}`)).json();
    // DS = 24,2+5+36 = 65,2 ; PR = 65,2 × 1,05 × 1,10 = 75,306 → PV = 75,306/0,75 = 100,408 → 100,41
    expect(item.calc_prix_vente).toBe('100.41');
    expect(item.history[0].reason).toBe('parametres');
    await admin.call('PUT', '/api/settings', { ...s, email: '', siret: '', iban: '', bic: '', vat_number: '', default_margin_pct: 20 });
  });
  it('duplication', async () => {
    const r = await administratif.call('POST', `/api/prices/${id}/duplicate`);
    expect(r.json().code).toBe('CARR-FAI-01-2');
    const copy = (await administratif.call('GET', `/api/prices/${r.json().id}`)).json();
    expect(copy.components.length).toBe(3);
  });
  it('modification en masse : +10 % sur les matériaux uniquement', async () => {
    const before = (await administratif.call('GET', `/api/prices/${id}`)).json();
    await administratif.call('POST', '/api/prices/bulk', { ids: [id], action: 'adjust_material_pct', value: '10' });
    const after = (await administratif.call('GET', `/api/prices/${id}`)).json();
    expect(after.components.map((c: { unit_cost: string | null }) => c.unit_cost)).toEqual(['24.2000', '5.5000', null]);
    expect(after.history[0].reason).toBe('masse');
    expect(Number(after.calc_prix_vente)).toBeGreaterThan(Number(before.calc_prix_vente));
  });
  it('recherche, filtre par corps d\'état, tri par prix', async () => {
    const r = (await lecteur.call('GET', '/api/prices?q=fa%C3%AFence&trade=CARR&sort=prix&dir=desc')).json();
    expect(r.total).toBe(3);
    const prices = r.rows.map((x: { calc_prix_vente: string }) => Number(x.calc_prix_vente));
    expect([...prices].sort((a, b) => b - a)).toEqual(prices);
  });
});

describe('Import / export Excel de la bibliothèque', () => {
  it('export → réimport à l\'identique : aucune modification de prix', async () => {
    const ex = await administratif.call('GET', '/api/prices/export.xlsx');
    expect(ex.statusCode).toBe(200);
    const before = (await administratif.call('GET', '/api/prices?pageSize=500')).json().rows.map((r: { code: string; calc_prix_vente: string }) => [r.code, r.calc_prix_vente]);
    const h0 = (await ctx.db.query('SELECT count(*)::int AS n FROM price_history')).rows[0].n;
    const r = await upload(administratif, '/api/prices/import?dryRun=0', 'biblio.xlsx', ex.rawPayload);
    expect(r.json()).toMatchObject({ committed: true, created: 0, errorCount: 0 });
    const after = (await administratif.call('GET', '/api/prices?pageSize=500')).json().rows.map((r: { code: string; calc_prix_vente: string }) => [r.code, r.calc_prix_vente]);
    expect(after).toEqual(before);
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM price_history')).rows[0].n).toBe(h0);
  });
  it('import de nouveaux ouvrages multi-composants, fournisseur créé, libellés tolérés', async () => {
    const buf = await xlsx({
      Ouvrages: [['Code', 'Corps d\'état', 'Désignation', 'Unité', 'Fiabilité', 'Marge %'], ['PEIN-001', 'PEIN', 'Peinture acrylique 2 couches', 'm²', 'Estimation', '30']],
      Composants: [['Code ouvrage', 'Type', 'Désignation', 'Unité', 'Quantité', 'Perte %', 'Prix unitaire HT', 'Fournisseur'],
        ['PEIN-001', 'Matériaux', 'Peinture', 'l', 0.2, 5, 8, 'Négoce Exemple'], ['PEIN-001', 'MO', 'Peintre', 'h', 0.25, 0, '']],
    });
    const r = await upload(administratif, '/api/prices/import?dryRun=0', 'n.xlsx', buf);
    expect(r.json()).toMatchObject({ committed: true, created: 1, errorCount: 0 });
    const row = (await administratif.call('GET', '/api/prices?q=PEIN-001')).json().rows[0];
    // DS = 0,2×1,05×8 + 0,25×45 = 1,68 + 11,25 = 12,93 ; PR = 12,93 × 1,155 = 14,93415 ; PV = /0,7 = 21,3345 → 21,33
    expect(row).toMatchObject({ calc_debourse_sec: '12.93', calc_prix_vente: '21.33', reliability: 'estimation' });
    expect((await ctx.db.query(`SELECT count(*)::int AS n FROM supplier WHERE name='Négoce Exemple'`)).rows[0].n).toBe(1);
  });
  it('fichier avec erreurs : rapport par ligne, rien d\'enregistré (tout ou rien)', async () => {
    const buf = await xlsx({
      Ouvrages: [['Code', 'Corps d\'état', 'Désignation', 'Unité'], ['OK-1', 'GO', 'Ouvrage correct', 'u'], ['KO-1', 'XXX', 'Corps d\'état faux', 'u'], ['KO-2', 'GO', 'Unité fausse', 'pouce'], ['OK-1', 'GO', 'Doublon', 'u']],
      Composants: [['Code ouvrage', 'Type', 'Quantité', 'Prix unitaire HT'], ['OK-1', 'materiau', -1, 10], ['ORPHELIN', 'materiau', 1, 1]],
    });
    const r = (await upload(administratif, '/api/prices/import?dryRun=0', 'e.xlsx', buf)).json();
    expect(r.committed).toBe(false);
    expect(r.errorCount).toBe(5);
    expect(r.errors.map((e: { row: string }) => e.row)).toEqual(['2', '3', '4', '5', '3']);
    expect((await administratif.call('GET', '/api/prices?q=OK-1')).json().total).toBe(0);
  });
  it('simulation (dryRun) : rien n\'est enregistré', async () => {
    const buf = await xlsx({ Ouvrages: [['Code', 'Corps d\'état', 'Désignation', 'Unité'], ['SIM-1', 'GO', 'Simulation', 'u']] });
    expect((await upload(administratif, '/api/prices/import?dryRun=1', 's.xlsx', buf)).json()).toMatchObject({ created: 1, committed: false });
    expect((await administratif.call('GET', '/api/prices?q=SIM-1')).json().total).toBe(0);
  });
  it('modèle d\'import téléchargeable', async () => {
    const r = await lecteur.call('GET', '/api/prices/modele-import.xlsx');
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });
});

describe('CSV', () => {
  it('guillemets, séparateur, retours ligne dans une cellule', () => {
    expect(parseCsv('a;b\r\n"x;1";"ligne\nsuite"\r\n')).toEqual([['a', 'b'], ['x;1', 'ligne\nsuite']]);
    expect(parseCsv('a,b\n1,2\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
});
