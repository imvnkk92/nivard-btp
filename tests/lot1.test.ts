import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, readdir, writeFile, readFile, rm } from 'node:fs/promises';
import * as tar from 'tar';
import { loadConfig } from '../server/src/config.js';
import { runBackup, runRestore } from '../server/src/backup.js';
import os from 'node:os';
import path from 'node:path';
import { setup, createUser, loginAs, PWD, type Ctx } from './helpers.js';
import { withTx } from '../server/src/db.js';
import { nextDocumentNumber } from '../server/src/sequences.js';
import { migrate } from '../server/src/migrate.js';
import { isValidSiret, isValidIban, isValidFrVat } from '../server/src/validators.js';
import { validatePasswordPolicy } from '../server/src/auth.js';

let ctx: Ctx;
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function multipart(field: string, filename: string, content: Buffer, mime: string) {
  const boundary = '----nivardtest';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

const validSettings = {
  legal_name: 'SARL DEMO BÂTIMENT (fictive)', legal_form: 'SARL', share_capital: '10 000 €',
  siret: '73282932000074', ape_code: '4399C', rcs: 'RCS Nanterre', vat_number: '',
  address_line1: '1 rue de l\'Exemple', address_line2: '', postal_code: '92110', city: 'Clichy', country: 'France',
  phone: '01 00 00 00 00', email: 'contact@exemple.fr', website: '', manager_name: 'Gérant Fictif',
  bank_name: 'Banque Exemple', iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP',
  insurer_name: 'Assureur Exemple', insurance_policy: 'POL-123', insurance_coverage: 'France métropolitaine',
  default_vat_rate: 20, quote_validity_days: 30, payment_terms: '30 jours', late_penalty_text: 'x',
  general_conditions: '', quote_footer: '', invoice_footer: '',
  default_hourly_rate: 45, default_site_costs_pct: 0, default_overhead_pct: 10, default_margin_pct: 20, min_margin_alert_pct: 10,
};

beforeAll(async () => {
  ctx = await setup();
  await createUser(ctx.db, 'admin@test.fr', 'admin');
  await createUser(ctx.db, 'direction@test.fr', 'direction');
  await createUser(ctx.db, 'admin2@test.fr', 'administratif');
  await createUser(ctx.db, 'conducteur@test.fr', 'conducteur');
  await createUser(ctx.db, 'lecture@test.fr', 'consultation');
  await createUser(ctx.db, 'nouveau@test.fr', 'administratif', { mustChange: true });
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('Validateurs', () => {
  it('SIRET / SIREN (clé de Luhn)', () => {
    expect(isValidSiret('533 892 634 00015')).toBe(true);
    expect(isValidSiret('53389263400016')).toBe(false);
    expect(isValidSiret('12345')).toBe(false);
  });
  it('IBAN (modulo 97)', () => {
    expect(isValidIban('FR76 3000 6000 0112 3456 7890 189')).toBe(true);
    expect(isValidIban('FR76 3000 6000 0112 3456 7890 188')).toBe(false);
  });
  it('TVA intracommunautaire FR', () => {
    expect(isValidFrVat('FR43533892634')).toBe(true);
    expect(isValidFrVat('FR44533892634')).toBe(false);
  });
  it('Politique de mot de passe', () => {
    expect(validatePasswordPolicy('court')).not.toBeNull();
    expect(validatePasswordPolicy('toutenminuscules')).not.toBeNull();
    expect(validatePasswordPolicy(PWD)).toBeNull();
  });
});

describe('Authentification', () => {
  it('connexion réussie : cookie httpOnly SameSite=Strict, /me renvoie rôle et permissions', async () => {
    const { res, call } = await loginAs(ctx.app, 'admin@test.fr');
    expect(res.statusCode).toBe(200);
    const c = res.cookies.find((c) => c.name === 'nivard_sid')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    const me = await call('GET', '/api/auth/me');
    expect(me.json().user.role).toBe('admin');
    expect(me.json().permissions).toContain('users.manage');
    expect(JSON.stringify(me.json())).not.toContain('password_hash');
  });

  it('mauvais mot de passe → 401 message générique, pas de cookie', async () => {
    const { res } = await loginAs(ctx.app, 'admin@test.fr', 'Mauvais-MotDePasse-1');
    expect(res.statusCode).toBe(401);
    expect(res.cookies.length).toBe(0);
    const unknown = await loginAs(ctx.app, 'inconnu@test.fr', 'Mauvais-MotDePasse-1');
    expect(unknown.res.json().error).toBe(res.json().error); // pas d'énumération des comptes
  });

  it('verrouillage après 5 échecs, même avec le bon mot de passe ensuite', async () => {
    await createUser(ctx.db, 'cible@test.fr', 'consultation');
    for (let i = 0; i < 5; i++) await loginAs(ctx.app, 'cible@test.fr', 'Faux-MotDePasse-9');
    const { res } = await loginAs(ctx.app, 'cible@test.fr');
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toMatch(/verrouillé/);
  });

  it('déconnexion : la session est révoquée côté serveur', async () => {
    const { call } = await loginAs(ctx.app, 'direction@test.fr');
    expect((await call('GET', '/api/auth/me')).statusCode).toBe(200);
    await call('POST', '/api/auth/logout');
    expect((await call('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('requête modifiante sans en-tête CSRF → 403', async () => {
    const { headers } = await loginAs(ctx.app, 'admin@test.fr');
    const res = await ctx.app.inject({ method: 'PUT', url: '/api/settings', headers: { cookie: headers.cookie }, payload: validSettings });
    expect(res.statusCode).toBe(403);
  });

  it('changement de mot de passe obligatoire bloque les autres API jusqu\'au changement', async () => {
    const { call } = await loginAs(ctx.app, 'nouveau@test.fr');
    expect((await call('GET', '/api/settings')).json().code).toBe('MUST_CHANGE_PASSWORD');
    expect((await call('POST', '/api/auth/change-password', { current: PWD, next: 'faible' })).statusCode).toBe(400);
    expect((await call('POST', '/api/auth/change-password', { current: PWD, next: 'Nouveau-Mdp-Solide-26' })).statusCode).toBe(200);
    expect((await call('GET', '/api/settings')).statusCode).toBe(200);
  });

  it('jeton de session forgé → 401', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: 'nivard_sid=forge' } });
    expect(res.statusCode).toBe(401);
  });
});

describe('Permissions par rôle', () => {
  it('non connecté → 401 sur les API protégées', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/settings' })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/users' })).statusCode).toBe(401);
  });
  it('matrice d\'accès attendue', async () => {
    const cases: [string, string, string, number][] = [
      ['lecture@test.fr', 'GET', '/api/settings', 403],
      ['lecture@test.fr', 'GET', '/api/audit', 403],
      ['conducteur@test.fr', 'GET', '/api/users', 403],
      ['admin2@test.fr', 'GET', '/api/settings', 200],
      ['admin2@test.fr', 'PUT', '/api/settings', 403],
      ['direction@test.fr', 'GET', '/api/audit', 200],
      ['direction@test.fr', 'GET', '/api/users', 403],
      ['admin@test.fr', 'GET', '/api/users', 200],
    ];
    for (const [email, method, url, expected] of cases) {
      const { call } = await loginAs(ctx.app, email);
      const res = await call(method as 'GET', url, method === 'PUT' ? validSettings : undefined);
      expect(res.statusCode, `${email} ${method} ${url}`).toBe(expected);
    }
  });
  it('l\'administrateur peut accorder un droit à un rôle, effet immédiat', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    const matrix = (await admin.call('GET', '/api/users/permissions')).json();
    const grants = [...matrix.grants, { role: 'consultation', permission: 'settings.read' }];
    expect((await admin.call('PUT', '/api/users/permissions', { grants })).statusCode).toBe(200);
    const lecteur = await loginAs(ctx.app, 'lecture@test.fr');
    expect((await lecteur.call('GET', '/api/settings')).statusCode).toBe(200);
    // retrait de tous les droits : l'admin conserve les siens
    await admin.call('PUT', '/api/users/permissions', { grants: [] });
    expect((await admin.call('GET', '/api/users')).statusCode).toBe(200);
    await admin.call('PUT', '/api/users/permissions', { grants: matrix.grants });
  });
  it('impossible de rétrograder ou désactiver le dernier administrateur', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    const users = (await admin.call('GET', '/api/users')).json();
    const me = users.find((u: { email: string }) => u.email === 'admin@test.fr');
    const r1 = await admin.call('PATCH', `/api/users/${me.id}`, { role: 'direction' });
    expect(r1.statusCode).toBe(400);
    const r2 = await admin.call('PATCH', `/api/users/${me.id}`, { is_active: false });
    expect(r2.statusCode).toBe(400);
  });
  it('création d\'utilisateur : mot de passe fort exigé, e-mail unique, changement forcé', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    expect((await admin.call('POST', '/api/users', { email: 'x@test.fr', full_name: 'X Y', role: 'conducteur', password: 'abc' })).statusCode).toBe(400);
    const ok = await admin.call('POST', '/api/users', { email: 'chef@test.fr', full_name: 'Chef Équipe', role: 'conducteur', password: 'Provisoire-Chef-2026' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().must_change_pwd).toBe(true);
    expect((await admin.call('POST', '/api/users', { email: 'CHEF@test.fr', full_name: 'Doublon', role: 'conducteur', password: 'Provisoire-Chef-2026' })).statusCode).toBe(409);
  });
  it('désactivation d\'un utilisateur → ses sessions sont coupées', async () => {
    const chef = await loginAs(ctx.app, 'conducteur@test.fr');
    expect((await chef.call('GET', '/api/auth/me')).statusCode).toBe(200);
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    const u = (await admin.call('GET', '/api/users')).json().find((u: { email: string }) => u.email === 'conducteur@test.fr');
    await admin.call('PATCH', `/api/users/${u.id}`, { is_active: false });
    expect((await chef.call('GET', '/api/auth/me')).statusCode).toBe(401);
    await admin.call('PATCH', `/api/users/${u.id}`, { is_active: true });
  });
});

describe('Paramètres entreprise', () => {
  it('enregistrement valide, IBAN normalisé, audit sans IBAN en clair', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    const res = await admin.call('PUT', '/api/settings', validSettings);
    expect(res.statusCode).toBe(200);
    expect(res.json().iban).toBe('FR76 3000 6000 0112 3456 7890 189');
    expect(res.json().default_overhead_pct).toBe('10.000'); // NUMERIC renvoyé en chaîne exacte
    const log = (await admin.call('GET', '/api/audit?action=settings.update')).json();
    expect(log.total).toBeGreaterThan(0);
    expect(JSON.stringify(log.rows)).not.toContain('3000 6000');
  });
  it('IBAN, SIRET et e-mail invalides → 400 avec le champ en cause', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    const res = await admin.call('PUT', '/api/settings', { ...validSettings, iban: 'FR7630006000011234567890188', siret: '12345678901234', email: 'pas-un-mail' });
    expect(res.statusCode).toBe(400);
    const fields = res.json().fields.map((f: { field: string }) => f.field);
    expect(fields).toEqual(expect.arrayContaining(['iban', 'siret', 'email']));
  });
  it('TVA par défaut inexistante → refusée', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    expect((await admin.call('PUT', '/api/settings', { ...validSettings, default_vat_rate: 7 })).statusCode).toBe(400);
  });
  it('logo PNG accepté puis servi ; faux PNG (texte renommé) refusé', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    const good = multipart('file', 'logo.png', PNG_1PX, 'image/png');
    const up = await ctx.app.inject({ method: 'POST', url: '/api/settings/logo', headers: { ...admin.headers, 'content-type': good.contentType }, payload: good.body });
    expect(up.statusCode).toBe(200);
    const get = await admin.call('GET', '/api/settings/logo');
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toBe('image/png');
    const bad = multipart('file', 'logo.png', Buffer.from('<script>alert(1)</script>'), 'image/png');
    const r = await ctx.app.inject({ method: 'POST', url: '/api/settings/logo', headers: { ...admin.headers, 'content-type': bad.contentType }, payload: bad.body });
    expect(r.statusCode).toBe(400);
    const files = await readdir(path.join(ctx.storage, 'files'));
    expect(files.length).toBe(1);
  });
  it('taux de TVA : ajout, doublon refusé, le taux par défaut ne peut pas être désactivé', async () => {
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    expect((await admin.call('POST', '/api/refs/vat-rates', { rate: 2.1, label: 'TVA 2,1 %' })).statusCode).toBe(200);
    expect((await admin.call('POST', '/api/refs/vat-rates', { rate: 20, label: 'Doublon' })).statusCode).toBe(409);
    const refs = (await admin.call('GET', '/api/refs')).json();
    const v20 = refs.vatRates.find((v: { rate: string }) => v.rate === '20.00');
    expect((await admin.call('PATCH', `/api/refs/vat-rates/${v20.id}`, { is_active: false })).statusCode).toBe(400);
  });
});

describe('Numérotation des documents', () => {
  it('format, chronologie et remise à zéro annuelle', async () => {
    const n1 = await withTx(ctx.db, (tx) => nextDocumentNumber(tx, 'devis', new Date('2026-03-01')));
    const n2 = await withTx(ctx.db, (tx) => nextDocumentNumber(tx, 'devis', new Date('2026-03-02')));
    const n3 = await withTx(ctx.db, (tx) => nextDocumentNumber(tx, 'devis', new Date('2027-01-02')));
    expect([n1, n2, n3]).toEqual(['D2026-0001', 'D2026-0002', 'D2027-0001']);
  });
  it('un rollback ne consomme pas de numéro (pas de trou)', async () => {
    await expect(withTx(ctx.db, async (tx) => { await nextDocumentNumber(tx, 'facture', new Date('2026-05-01')); throw new Error('échec'); })).rejects.toThrow();
    expect(await withTx(ctx.db, (tx) => nextDocumentNumber(tx, 'facture', new Date('2026-05-01')))).toBe('F2026-0001');
  });
  it('30 attributions concurrentes → 30 numéros uniques et consécutifs', async () => {
    const nums = await Promise.all(Array.from({ length: 30 }, () => withTx(ctx.db, (tx) => nextDocumentNumber(tx, 'avoir', new Date('2026-06-01')))));
    const n = nums.map((s) => Number(s.split('-')[1])).sort((a, b) => a - b);
    expect(new Set(n).size).toBe(30);
    expect(n[0]).toBe(1);
    expect(n[29]).toBe(30);
  });
  it('changement de préfixe refusé une fois des numéros émis dans l\'année', async () => {
    await withTx(ctx.db, (tx) => nextDocumentNumber(tx, 'commande'));
    const admin = await loginAs(ctx.app, 'admin@test.fr');
    expect((await admin.call('PUT', '/api/refs/sequences/commande', { prefix: 'CMD', padding: 5 })).statusCode).toBe(400);
    expect((await admin.call('PUT', '/api/refs/sequences/situation', { prefix: 'SIT', padding: 4 })).statusCode).toBe(200);
  });
});

describe('Base de données et traçabilité', () => {
  it('le journal d\'audit est inaltérable', async () => {
    await expect(ctx.db.query('UPDATE audit_log SET action = \'x\'')).rejects.toThrow(/lecture seule/);
    await expect(ctx.db.query('DELETE FROM audit_log')).rejects.toThrow(/lecture seule/);
  });
  it('les migrations sont idempotentes', async () => {
    expect(await migrate(ctx.db)).toEqual([]);
  });
  it('une migration modifiée après application est détectée', async () => {
    await ctx.db.query(`UPDATE schema_migration SET checksum='altere' WHERE name='001_socle.sql'`);
    await expect(migrate(ctx.db)).rejects.toThrow(/modifiée/);
    const sql = await readFile(new URL('../migrations/001_socle.sql', import.meta.url), 'utf8');
    const { createHash } = await import('node:crypto');
    await ctx.db.query(`UPDATE schema_migration SET checksum=$1 WHERE name='001_socle.sql'`, [createHash('sha256').update(sql).digest('hex')]);
  });
  it('les montants NUMERIC ne perdent pas de précision', async () => {
    const { rows } = await ctx.db.query(`SELECT (0.1::numeric + 0.2::numeric) AS s`);
    expect(rows[0].s).toBe('0.3');
  });
});

describe('Sauvegarde et restauration (scénario 12)', () => {
  it('sauvegarde → altération → restauration retrouve les données et le logo', async () => {
    const dest = await mkdtemp(path.join(os.tmpdir(), 'nivard-bak-'));
    const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: ctx.testUrl, STORAGE_DIR: ctx.storage });
    const before = (await ctx.db.query('SELECT count(*)::int AS n FROM app_user')).rows[0].n;
    const archive = await runBackup(cfg, dest);
    expect((await readdir(dest)).filter((f) => f.endsWith('.tar')).length).toBe(1);

    await ctx.db.query(`DELETE FROM user_session; DELETE FROM app_user WHERE email LIKE 'chef@%'`);
    await ctx.db.query(`UPDATE company_settings SET legal_name='ALTÉRÉ'`);
    await rm(path.join(ctx.storage, 'files'), { recursive: true });

    await runRestore(cfg, archive);
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM app_user')).rows[0].n).toBe(before);
    expect((await ctx.db.query('SELECT legal_name FROM company_settings')).rows[0].legal_name).toBe(validSettings.legal_name);
    expect((await readdir(path.join(ctx.storage, 'files'))).length).toBe(1);
  }, 60_000);

  it('archive altérée → restauration refusée sans rien modifier', async () => {
    const dest = await mkdtemp(path.join(os.tmpdir(), 'nivard-bak-'));
    const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: ctx.testUrl, STORAGE_DIR: ctx.storage });
    const archive = await runBackup(cfg, dest);
    // On remplace base.dump par un contenu différent dans l'archive
    const work = await mkdtemp(path.join(os.tmpdir(), 'nivard-alt-'));
    await tar.x({ file: archive, cwd: work });
    await writeFile(path.join(work, 'base.dump'), 'falsifié');
    await tar.c({ cwd: work, file: archive }, ['base.dump', 'fichiers.tar.gz', 'manifeste.json']);
    await ctx.db.query(`UPDATE company_settings SET legal_name='INCHANGÉ'`);
    await expect(runRestore(cfg, archive)).rejects.toThrow(/corrompue/);
    expect((await ctx.db.query('SELECT legal_name FROM company_settings')).rows[0].legal_name).toBe('INCHANGÉ');
  }, 60_000);

  it('rétention : au plus 30 sauvegardes conservées', async () => {
    const dest = await mkdtemp(path.join(os.tmpdir(), 'nivard-bak-'));
    for (let i = 0; i < 31; i++) await writeFile(path.join(dest, `nivard-sauvegarde-20200101-${String(i).padStart(6, '0')}.tar`), '');
    const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: ctx.testUrl, STORAGE_DIR: ctx.storage });
    const newest = await runBackup(cfg, dest);
    const left = (await readdir(dest)).filter((f) => f.endsWith('.tar'));
    expect(left.length).toBe(30);
    expect(left).toContain(path.basename(newest));
  }, 60_000);
});

describe('Limitation des tentatives par IP', () => {
  it('après 20 échecs depuis une IP, même un bon mot de passe reçoit 429', async () => {
    const { resetIpLimiter } = await import('../server/src/routes/auth.js');
    resetIpLimiter();
    for (let i = 0; i < 20; i++) await loginAs(ctx.app, `inconnu${i}@test.fr`, 'Faux-MotDePasse-9');
    expect((await loginAs(ctx.app, 'admin@test.fr')).res.statusCode).toBe(429);
    resetIpLimiter();
    expect((await loginAs(ctx.app, 'admin@test.fr')).res.statusCode).toBe(200);
  });
});

describe('Paramètres : champs non envoyés conservés', () => {
  it('une mise à jour partielle n\'efface pas les textes et comptes existants', async () => {
    const { call } = await loginAs(ctx.app, 'admin@test.fr');
    const cur = (await call('GET', '/api/settings')).json();
    expect(cur.acc_sales).toBe('704000');
    expect(cur.quote_intro_particulier).toMatch(/Suite à votre demande/);
    await call('PUT', '/api/settings', validSettings);
    const after = (await call('GET', '/api/settings')).json();
    expect(after.acc_sales).toBe('704000');
    expect(after.quote_intro_particulier).toBe(cur.quote_intro_particulier);
  });
});
