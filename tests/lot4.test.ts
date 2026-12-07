import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, createUser, loginAs, seedCompany, acceptedQuoteSite, type Ctx } from './helpers.js';

let ctx: Ctx;
type Client = Awaited<ReturnType<typeof loginAs>>;
let admin: Client, cond: Client, lect: Client, ouvrier: Client;
let siteId: string, empA: string, empB: string;
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

beforeAll(async () => {
  ctx = await setup();
  await createUser(ctx.db, 'admin@test.fr', 'admin');
  await createUser(ctx.db, 'cond@test.fr', 'conducteur');
  await createUser(ctx.db, 'lect@test.fr', 'consultation');
  const ouvrierUser = await createUser(ctx.db, 'ouvrier@test.fr', 'conducteur');
  admin = await loginAs(ctx.app, 'admin@test.fr');
  cond = await loginAs(ctx.app, 'cond@test.fr');
  lect = await loginAs(ctx.app, 'lect@test.fr');
  await seedCompany(ctx.db);
  siteId = (await acceptedQuoteSite(admin)).siteId;
  empA = (await admin.call('POST', '/api/employees', { full_name: 'Ouvrier A (fictif)', job_title: 'Maçon', hourly_cost: '40' })).json().id;
  empB = (await admin.call('POST', '/api/employees', { full_name: 'Ouvrier B (fictif)', job_title: 'Peintre', hourly_cost: '35,50', user_id: ouvrierUser })).json().id;
  // L'ouvrier B se connecte avec un rôle qui saisit les heures mais sans validation
  await ctx.db.query(`DELETE FROM role_permission WHERE role='conducteur' AND permission='timesheets.validate'`);
  ouvrier = await loginAs(ctx.app, 'ouvrier@test.fr');
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('Chantiers (scénarios 6 à 8)', () => {
  it('fiche chantier liée au client et au devis, budget initial', async () => {
    const s = (await admin.call('GET', `/api/sites/${siteId}`)).json();
    expect(s.quote_number).toMatch(/^D\d{4}-0001$/);
    expect(s.code).toMatch(/^CH\d{4}-0001$/);
    expect(s.finance.totals).toMatchObject({ sale: '2000.00', budget_cost: '1400.00', forecast_margin: '600.00', forecast_margin_pct: '30.00' });
    expect(s.finance.hours.prevues).toBe('20.00');
  });

  it('conducteur : voit le chantier mais pas les données financières', async () => {
    const s = (await cond.call('GET', `/api/sites/${siteId}`)).json();
    expect(s.finance).toBeNull();
    expect(s.budget_lines).toEqual([]);
    expect((await cond.call('GET', `/api/sites/${siteId}/finance`)).statusCode).toBe(403);
    expect((await lect.call('PATCH', `/api/sites/${siteId}/status`, { status: 'en_cours' })).statusCode).toBe(403);
  });

  it('passage en cours : date de début réelle posée automatiquement', async () => {
    await cond.call('PATCH', `/api/sites/${siteId}/status`, { status: 'en_cours' });
    expect((await admin.call('GET', `/api/sites/${siteId}`)).json().actual_start).toBe(today);
  });

  it('heures : coût figé à la saisie, heures supplémentaires majorées', async () => {
    const r = await cond.call('POST', '/api/timesheets', { site_id: siteId, employee_id: empA, work_date: yesterday, hours_normal: '7', hours_overtime: '2', task_label: 'Démolition' });
    expect(r.statusCode).toBe(200);
    const row = (await admin.call('GET', `/api/timesheets?site_id=${siteId}`)).json()[0];
    expect(row.cost).toBe('380.00'); // 7 × 40 + 2 × 40 × 1,25
    // Le conducteur ne voit pas les coûts
    expect((await cond.call('GET', `/api/timesheets?site_id=${siteId}`)).json()[0].cost).toBeUndefined();
  });

  it('plus de 24 h par jour et par salarié refusé, tous chantiers confondus', async () => {
    const r = await cond.call('POST', '/api/timesheets', { site_id: siteId, employee_id: empA, work_date: yesterday, hours_normal: '16' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/24 h/);
    expect((await cond.call('POST', '/api/timesheets', { site_id: siteId, employee_id: empA, work_date: yesterday })).statusCode).toBe(400);
  });

  it('un salarié lié à un compte ne saisit que ses propres heures', async () => {
    expect((await ouvrier.call('POST', '/api/timesheets', { site_id: siteId, employee_id: empA, work_date: today, hours_normal: '1' })).statusCode).toBe(403);
    expect((await ouvrier.call('POST', '/api/timesheets', { site_id: siteId, employee_id: empB, work_date: today, hours_normal: '8', hours_travel: '1' })).statusCode).toBe(200);
  });

  it('heures prévues / déclarées / validées distinguées ; seul le validé compte en coût', async () => {
    let f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.hours).toEqual({ prevues: '20.00', declarees: '18.00', validees: '0.00' });
    expect(f.real.main_oeuvre).toBe('0.00');
    const ids = (await admin.call('GET', `/api/timesheets?site_id=${siteId}&status=declare`)).json().map((t: { id: string }) => t.id);
    expect((await ouvrier.call('POST', '/api/timesheets/validate', { ids, action: 'valider' })).statusCode).toBe(403);
    await admin.call('POST', '/api/timesheets/validate', { ids, action: 'valider' });
    f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.hours.validees).toBe('18.00');
    expect(f.real.main_oeuvre).toBe('699.50'); // 380 + 9 × 35,50
  });

  it('heures validées non modifiables ; dévalidation tracée', async () => {
    const t = (await admin.call('GET', `/api/timesheets?site_id=${siteId}&status=valide`)).json()[0];
    expect((await cond.call('DELETE', `/api/timesheets/${t.id}`)).statusCode).toBe(409);
    await admin.call('POST', '/api/timesheets/validate', { ids: [t.id], action: 'devalider' });
    expect((await admin.call('GET', `/api/timesheets?status=declare`)).json().length).toBe(1);
    await admin.call('POST', '/api/timesheets/validate', { ids: [t.id], action: 'valider' });
  });

  it('dépenses directes (achats) et comparaison budget / réel avec alertes (scénario 8)', async () => {
    expect((await cond.call('POST', `/api/sites/${siteId}/expenses`, { category: 'materiau', label: 'X', amount_ht: '10' })).statusCode).toBe(403);
    await admin.call('POST', `/api/sites/${siteId}/expenses`, { category: 'materiau', label: 'Ciment et sable', amount_ht: '320,40' });
    await admin.call('POST', `/api/sites/${siteId}/expenses`, { category: 'materiau', label: 'Carrelage', amount_ht: '250' });
    await admin.call('POST', `/api/sites/${siteId}/expenses`, { category: 'evacuation', label: 'Benne', amount_ht: '180' });
    const f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.real.materiau).toBe('570.40');
    expect(f.totals.real_cost).toBe('1449.90');            // 570,40 + 180 + 699,50
    const codes = f.alerts.map((a: { code: string }) => a.code);
    expect(codes).toContain('depassement');                // matériaux 570,40 > 500
    expect(codes).toContain('hors_budget');                // évacuation non prévue
    expect(codes).toContain('engage');                     // 1449,90 > 1400
  });

  it('avancement physique → coût projeté et alerte de marge qui se dégrade', async () => {
    const s = (await admin.call('GET', `/api/sites/${siteId}`)).json();
    await admin.call('PUT', `/api/sites/${siteId}`, { ...s, progress_pct: '50' });
    const f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.totals.projected_cost).toBe('2899.80');        // 1449,90 / 0,5
    expect(f.totals.projected_margin).toBe('-899.80');
    expect(f.alerts.map((a: { code: string }) => a.code)).toContain('marge');
  });

  it('ajustement de budget tracé, motif obligatoire', async () => {
    expect((await admin.call('POST', `/api/sites/${siteId}/budget`, { category: 'evacuation', amount: '200', label: '' })).statusCode).toBe(400);
    await admin.call('POST', `/api/sites/${siteId}/budget`, { category: 'evacuation', amount: '200', label: 'Benne non prévue au devis' });
    const f = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(f.alerts.map((a: { code: string }) => a.code)).not.toContain('hors_budget');
  });

  it('tâches, jalons et retards', async () => {
    await cond.call('POST', `/api/sites/${siteId}/tasks`, { title: 'Démolition', start_date: '2026-01-05', end_date: '2026-01-09', planned_hours: '16', progress_pct: '50' });
    await cond.call('POST', `/api/sites/${siteId}/tasks`, { title: 'Réception', start_date: '2099-01-01', end_date: '2099-01-01', is_milestone: true });
    expect((await cond.call('POST', `/api/sites/${siteId}/tasks`, { title: 'Erreur', start_date: '2026-02-10', end_date: '2026-02-01' })).statusCode).toBe(400);
    const s = (await cond.call('GET', `/api/sites/${siteId}`)).json();
    expect(s.delays.late_tasks.map((t: { title: string }) => t.title)).toEqual(['Démolition']);
    const list = (await cond.call('GET', '/api/sites')).json().rows;
    expect(list[0].late_tasks).toBe(1);
  });

  it('journal : compte rendu, réserve ouverte puis levée, photo jointe', async () => {
    await cond.call('POST', `/api/sites/${siteId}/entries`, { kind: 'compte_rendu', title: 'Réunion n°1', body: 'Démarrage des travaux.' });
    const res = (await cond.call('POST', `/api/sites/${siteId}/entries`, { kind: 'reserve', title: 'Joint silicone salle de bain', location: 'SDB' })).json();
    expect(res.status).toBe('ouverte');
    expect((await cond.call('GET', '/api/sites')).json().rows[0].open_reserves).toBe(1);
    await cond.call('PATCH', `/api/sites/${siteId}/entries/${res.id}`, { lifted: true });
    expect((await cond.call('GET', '/api/sites')).json().rows[0].open_reserves).toBe(0);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const boundary = '----x';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nphoto\r\n--${boundary}\r\nContent-Disposition: form-data; name="phase"\r\n\r\navant\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="avant.png"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await ctx.app.inject({ method: 'POST', url: `/api/sites/${siteId}/entries`, headers: { ...cond.headers, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(up.statusCode).toBe(200);
    const f = await cond.call('GET', `/api/sites/${siteId}/entries/${up.json().id}/file`);
    expect(f.headers['content-type']).toBe('image/png');
  });

  it('chantier terminé : date de fin et avancement 100 %, plus de saisie d\'heures', async () => {
    await admin.call('PATCH', `/api/sites/${siteId}/status`, { status: 'termine' });
    const s = (await admin.call('GET', `/api/sites/${siteId}`)).json();
    expect(s).toMatchObject({ status: 'termine', actual_end: today, progress_pct: '100.00' });
    expect((await admin.call('POST', '/api/timesheets', { site_id: siteId, employee_id: empA, work_date: today, hours_normal: '1' })).json().error).toMatch(/terminé/);
  });

  it('planning et export des heures', async () => {
    const p = (await cond.call('GET', '/api/sites/planning?from=2026-01-01&to=2026-12-31')).json();
    expect(p.sites.length).toBe(1);
    const x = await admin.call('GET', `/api/timesheets/export.xlsx?from=2026-01-01&to=2099-12-31`);
    expect(x.statusCode).toBe(200);
    expect(x.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });

  it('création manuelle d\'un chantier sans devis', async () => {
    const c = (await admin.call('GET', '/api/clients')).json().rows[0].id;
    const r = await admin.call('POST', '/api/sites', { name: 'Dépannage plomberie', client_id: c, planned_start: '2026-11-02', planned_end: '2026-11-03' });
    expect(r.json().code).toMatch(/-0002$/);
  });
});

describe('Budget chantier incomplet', () => {
  it('ligne vendue sans coût prévu : budget signalé incomplet (marge non surestimée en silence)', async () => {
    const cid = (await admin.call('POST', '/api/clients', { kind: 'particulier', name: 'Client Sans Coût (fictif)' })).json().id;
    const q = (await admin.call('POST', '/api/quotes', { client_id: cid, title: 'Travaux divers', site_line1: '1 rue Test', site_city: 'Clichy' })).json();
    await admin.call('PUT', `/api/quotes/${q.id}/versions/${q.version_id}`, { doc_date: today, validity_days: 30, discount_pct: '0', deposit_pct: '0',
      lines: [{ line_type: 'item', designation: 'Ligne libre sans déboursé', unit_code: 'ft', quantity: '1', unit_price: '800', vat_rate: '10' }] });
    const a = (await admin.call('POST', `/api/quotes/${q.id}/versions/${q.version_id}/accept`, { accepted_by_name: 'M. Test' })).json();
    const f = (await admin.call('GET', `/api/sites/${a.site_id}/finance`)).json();
    expect(f.totals.uncosted_sale_ht).toBe('800.00');
    expect(f.alerts.map((x: { code: string }) => x.code)).toContain('budget_incomplet');
    const ok = (await admin.call('GET', `/api/sites/${siteId}/finance`)).json();
    expect(ok.alerts.map((x: { code: string }) => x.code)).not.toContain('budget_incomplet');
  });
});
