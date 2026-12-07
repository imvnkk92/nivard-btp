import type { FastifyInstance } from 'fastify';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/src/config.js';
import { createPool, type Db } from '../server/src/db.js';
import { migrate } from '../server/src/migrate.js';
import { buildApp } from '../server/src/app.js';
import { hashPassword } from '../server/src/auth.js';
import { resetIpLimiter } from '../server/src/routes/auth.js';
import { extractText, getDocumentProxy } from 'unpdf';

export const PWD = 'Chantier-Test-2026!';

export interface Ctx { db: Db; app: FastifyInstance; storage: string; testUrl: string }

/** Base de test vidée et recréée ; refuse de tourner sur la base principale. */
export async function setup(): Promise<Ctx> {
  const base = loadConfig({ NODE_ENV: 'test' });
  const testUrl = base.TEST_DATABASE_URL;
  if (!testUrl || testUrl === base.DATABASE_URL) throw new Error('TEST_DATABASE_URL doit être défini et différent de DATABASE_URL');
  const storage = await mkdtemp(path.join(os.tmpdir(), 'nivard-test-'));
  const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: testUrl, STORAGE_DIR: storage });
  const db = createPool(testUrl);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const app = await buildApp(db, cfg);
  resetIpLimiter();
  return { db, app, storage, testUrl };
}

export async function createUser(db: Db, email: string, role: string, opts: { mustChange?: boolean } = {}) {
  const { rows } = await db.query(
    `INSERT INTO app_user(email, full_name, role, password_hash, must_change_pwd) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [email, `Test ${role}`, role, await hashPassword(PWD), opts.mustChange ?? false],
  );
  return rows[0].id as string;
}

/** Client HTTP qui garde le cookie de session et envoie l'en-tête CSRF. */
export async function loginAs(app: FastifyInstance, email: string, password = PWD) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-nivard-csrf': '1' }, payload: { email, password } });
  const cookie = res.cookies.find((c) => c.name === 'nivard_sid');
  const headers = { 'x-nivard-csrf': '1', ...(cookie ? { cookie: `nivard_sid=${cookie.value}` } : {}) };
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers, payload: payload as Record<string, unknown> | undefined });
  return { res, call, headers };
}

export async function pdfText(buf: Buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: true });
  return (text as string).replace(/ /g, ' ');
}


export async function seedCompany(db: Db) {
  await db.query(`UPDATE company_settings SET legal_name='SARL DÉMO BÂTIMENT (fictive)', siret='73282932000074', address_line1='1 rue de l''Exemple', postal_code='92110', city='Clichy',
    insurer_name='Assureur Exemple', insurance_policy='POL-123', default_hourly_rate=45, default_site_costs_pct=5, default_overhead_pct=10, default_margin_pct=20`);
}


const today = new Date().toISOString().slice(0, 10);
type Client = Awaited<ReturnType<typeof loginAs>>;
/** Crée un client + un devis accepté → chantier, avec budget connu : CA 2000 € HT, matériaux 500 €, MO 900 € (20 h). */
export async function acceptedQuoteSite(c: Client) {
  const clientId = (await c.call('POST', '/api/clients', { kind: 'bailleur', name: 'Bailleur Exemple (fictif)' })).json().id;
  const q = (await c.call('POST', '/api/quotes', { client_id: clientId, title: 'Réfection logement 12', site_line1: '5 rue Test', site_city: 'Clichy' })).json();
  await c.call('PUT', `/api/quotes/${q.id}/versions/${q.version_id}`, {
    doc_date: today, validity_days: 30, discount_pct: '0', deposit_pct: '30',
    lines: [{ line_type: 'item', designation: 'Rénovation complète', unit_code: 'ft', quantity: '1', unit_price: '2000', vat_rate: '10', unit_cost: '1400', cost_by_kind: { materiau: '500', main_oeuvre: '900' }, hours_per_unit: '20' }],
  });
  const a = (await c.call('POST', `/api/quotes/${q.id}/versions/${q.version_id}/accept`, { accepted_by_name: 'Mme Bailleur' })).json();
  return { clientId, quoteId: q.id, versionId: q.version_id, siteId: a.site_id as string };
}

