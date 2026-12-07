import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { isValidSiret } from '../validators.js';
import { storeFile, readStoredFile } from '../files.js';
import { readTabular, writeXlsx } from '../excel.js';
import { readUpload } from './prices.js';

export const CLIENT_KINDS = ['particulier', 'entreprise', 'syndic', 'architecte', 'moe', 'bailleur', 'collectivite', 'autre'] as const;
const KIND_ALIASES: Record<string, (typeof CLIENT_KINDS)[number]> = {
  particulier: 'particulier', entreprise: 'entreprise', societe: 'entreprise', syndic: 'syndic', architecte: 'architecte',
  moe: 'moe', maitre_d_oeuvre: 'moe', maitre_doeuvre: 'moe', bailleur: 'bailleur', collectivite: 'collectivite', mairie: 'collectivite', autre: 'autre',
};
const key = (s = '') => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const txt = (max = 300) => z.string().trim().max(max).default('');
const email = z.union([z.literal(''), z.string().trim().email('E-mail invalide').max(200)]).default('');

export const clientSchema = z.object({
  kind: z.enum(CLIENT_KINDS),
  status: z.enum(['prospect', 'client']).default('client'),
  name: z.string().trim().min(1, 'Nom obligatoire').max(200),
  siret: txt(20).transform((v) => v.replace(/\s/g, '')).refine((v) => v === '' || isValidSiret(v), 'SIRET / SIREN invalide'),
  vat_number: txt(20).transform((v) => v.replace(/\s/g, '').toUpperCase()),
  email, phone: txt(30),
  address_line1: txt(), address_line2: txt(), postal_code: txt(10), city: txt(100), country: txt(60).transform((v) => v || 'France'),
  payment_terms: txt(1000), notes: txt(10000),
});
const contactSchema = z.object({ full_name: z.string().trim().min(1, 'Nom obligatoire').max(150), job_title: txt(100), email, phone: txt(30), is_primary: z.boolean().default(false) });
const addressSchema = z.object({ label: txt(100), address_line1: z.string().trim().min(1, 'Adresse obligatoire').max(300), address_line2: txt(), postal_code: txt(10), city: txt(100), access_notes: txt(1000) });
const activitySchema = z.object({
  kind: z.enum(['note', 'appel', 'compte_rendu', 'relance']), body: z.string().trim().min(1, 'Texte obligatoire').max(10000),
  due_date: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional().transform((v) => v || null),
  assigned_to: z.string().uuid().nullable().optional(),
}).refine((a) => a.kind !== 'relance' || a.due_date, { message: 'Date de relance obligatoire', path: ['due_date'] });

const COLS = Object.keys(clientSchema.shape) as (keyof z.infer<typeof clientSchema>)[];
const SORTS: Record<string, string> = { name: 'lower(c.name)', kind: 'c.kind', city: 'lower(c.city)', created: 'c.created_at', updated: 'c.updated_at' };

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('clients.read') };
  const write = { preHandler: app.requirePerm('clients.write') };
  const idParam = z.object({ id: z.string().uuid() });

  async function ensureClient(id: string) {
    if (!(await db.query('SELECT 1 FROM client WHERE id=$1', [id])).rowCount) throw new HttpError(404, 'Client introuvable.');
  }

  app.get('/', read, async (req) => {
    const q = z.object({
      q: z.string().max(100).optional(), kind: z.enum(CLIENT_KINDS).optional(), status: z.enum(['prospect', 'client']).optional(),
      archived: z.enum(['0', '1']).default('0'), sort: z.string().default('name'), dir: z.enum(['asc', 'desc']).default('asc'),
      page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(1000).default(50),
    }).parse(req.query);
    const where = ['c.is_archived = $1'];
    const p: unknown[] = [q.archived === '1'];
    if (q.q) {
      p.push(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`);
      where.push(`(c.name ILIKE $${p.length} OR c.city ILIKE $${p.length} OR c.email ILIKE $${p.length} OR c.siret ILIKE $${p.length} OR c.postal_code ILIKE $${p.length}
        OR EXISTS (SELECT 1 FROM client_contact k WHERE k.client_id=c.id AND (k.full_name ILIKE $${p.length} OR k.email ILIKE $${p.length})))`);
    }
    if (q.kind) { p.push(q.kind); where.push(`c.kind = $${p.length}`); }
    if (q.status) { p.push(q.status); where.push(`c.status = $${p.length}`); }
    const w = where.join(' AND ');
    const total = (await db.query(`SELECT count(*) AS n FROM client c WHERE ${w}`, p)).rows[0].n;
    p.push(q.pageSize, (q.page - 1) * q.pageSize);
    const { rows } = await db.query(
      `SELECT c.id, c.kind, c.status, c.name, c.email, c.phone, c.postal_code, c.city, c.updated_at,
              (SELECT full_name FROM client_contact k WHERE k.client_id=c.id ORDER BY is_primary DESC, created_at LIMIT 1) AS main_contact,
              (SELECT min(due_date) FROM client_activity a WHERE a.client_id=c.id AND a.kind='relance' AND a.done_at IS NULL) AS next_reminder
         FROM client c WHERE ${w} ORDER BY ${SORTS[q.sort] ?? SORTS.name} ${q.dir}, c.id LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    return { total, page: q.page, pageSize: q.pageSize, rows };
  });

  // Détection de doublons avant création (même nom, ou même SIRET)
  app.get('/duplicates', read, async (req) => {
    const q = z.object({ name: z.string().max(200).default(''), siret: z.string().max(20).default(''), exclude: z.string().uuid().optional() }).parse(req.query);
    const { rows } = await db.query(
      `SELECT id, name, city, siret FROM client WHERE id IS DISTINCT FROM $3 AND ((lower(trim(name)) = lower(trim($1)) AND $1 <> '') OR (siret <> '' AND siret = $2)) LIMIT 5`,
      [q.name, q.siret.replace(/\s/g, ''), q.exclude ?? null]);
    return rows;
  });

  app.get('/reminders', read, async (req) => {
    const q = z.object({ days: z.coerce.number().int().min(0).max(365).default(7), mine: z.enum(['0', '1']).default('0') }).parse(req.query);
    const { rows } = await db.query(
      `SELECT a.id, a.body, a.due_date, a.client_id, c.name AS client_name, u.full_name AS assigned_name, a.due_date < current_date AS overdue
         FROM client_activity a JOIN client c ON c.id=a.client_id LEFT JOIN app_user u ON u.id=a.assigned_to
        WHERE a.kind='relance' AND a.done_at IS NULL AND a.due_date <= current_date + $1::int AND NOT c.is_archived
          AND ($2 = '0' OR a.assigned_to = $3 OR a.assigned_to IS NULL)
        ORDER BY a.due_date, c.name LIMIT 100`, [q.days, q.mine, req.user!.id]);
    return rows;
  });

  app.get('/:id', read, async (req) => {
    const { id } = idParam.parse(req.params);
    const c = (await db.query('SELECT * FROM client WHERE id=$1', [id])).rows[0];
    if (!c) throw new HttpError(404, 'Client introuvable.');
    const [contacts, addresses, activities, attachments] = await Promise.all([
      db.query('SELECT * FROM client_contact WHERE client_id=$1 ORDER BY is_primary DESC, full_name', [id]),
      db.query('SELECT * FROM client_site_address WHERE client_id=$1 ORDER BY created_at', [id]),
      db.query(`SELECT a.*, u.full_name AS author_name, v.full_name AS assigned_name FROM client_activity a
                  LEFT JOIN app_user u ON u.id=a.created_by LEFT JOIN app_user v ON v.id=a.assigned_to
                 WHERE a.client_id=$1 ORDER BY a.created_at DESC LIMIT 200`, [id]),
      db.query(`SELECT f.id, f.original_name, f.mime_type, f.size_bytes, f.created_at, a.label FROM client_attachment a JOIN stored_file f ON f.id=a.file_id
                 WHERE a.client_id=$1 ORDER BY f.created_at DESC`, [id]),
    ]);
    // Historique devis / chantiers / factures : alimenté par les lots 3 à 5
    return { ...c, contacts: contacts.rows, site_addresses: addresses.rows, activities: activities.rows, attachments: attachments.rows };
  });

  app.post('/', write, async (req) => {
    const b = clientSchema.parse(req.body);
    const { rows } = await db.query(
      `INSERT INTO client(${COLS.join(',')}, created_by) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(',')}, $${COLS.length + 1}) RETURNING *`,
      [...COLS.map((k) => b[k]), req.user!.id]);
    await audit(db, { userId: req.user!.id, action: 'client.create', entity: 'client', entityId: rows[0].id, details: { name: b.name }, ip: req.ip });
    return rows[0];
  });

  app.put('/:id', write, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = clientSchema.parse(req.body);
    const { rows } = await db.query(`UPDATE client SET ${COLS.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...COLS.map((k) => b[k])]);
    if (!rows[0]) throw new HttpError(404, 'Client introuvable.');
    await audit(db, { userId: req.user!.id, action: 'client.update', entity: 'client', entityId: id, ip: req.ip });
    return rows[0];
  });

  // Pas de suppression : un client peut être lié à des devis et factures. On l'archive.
  app.post('/:id/archive', write, async (req) => {
    const { id } = idParam.parse(req.params);
    const { archived } = z.object({ archived: z.boolean() }).parse(req.body);
    const r = await db.query('UPDATE client SET is_archived=$2, updated_at=now() WHERE id=$1', [id, archived]);
    if (!r.rowCount) throw new HttpError(404, 'Client introuvable.');
    await audit(db, { userId: req.user!.id, action: archived ? 'client.archive' : 'client.unarchive', entity: 'client', entityId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- Contacts ----
  app.post('/:id/contacts', write, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = contactSchema.parse(req.body);
    await ensureClient(id);
    return withTx(db, async (tx) => {
      if (b.is_primary) await tx.query('UPDATE client_contact SET is_primary=false WHERE client_id=$1', [id]);
      return (await tx.query('INSERT INTO client_contact(client_id, full_name, job_title, email, phone, is_primary) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [id, b.full_name, b.job_title, b.email, b.phone, b.is_primary])).rows[0];
    });
  });
  app.put('/:id/contacts/:cid', write, async (req) => {
    const { id, cid } = z.object({ id: z.string().uuid(), cid: z.string().uuid() }).parse(req.params);
    const b = contactSchema.parse(req.body);
    return withTx(db, async (tx) => {
      if (b.is_primary) await tx.query('UPDATE client_contact SET is_primary=false WHERE client_id=$1', [id]);
      const r = await tx.query('UPDATE client_contact SET full_name=$3, job_title=$4, email=$5, phone=$6, is_primary=$7 WHERE id=$2 AND client_id=$1 RETURNING *',
        [id, cid, b.full_name, b.job_title, b.email, b.phone, b.is_primary]);
      if (!r.rows[0]) throw new HttpError(404, 'Contact introuvable.');
      return r.rows[0];
    });
  });
  app.delete('/:id/contacts/:cid', write, async (req) => {
    const { id, cid } = z.object({ id: z.string().uuid(), cid: z.string().uuid() }).parse(req.params);
    await db.query('DELETE FROM client_contact WHERE id=$2 AND client_id=$1', [id, cid]);
    return { ok: true };
  });

  // ---- Adresses de chantier ----
  app.post('/:id/addresses', write, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = addressSchema.parse(req.body);
    await ensureClient(id);
    return (await db.query('INSERT INTO client_site_address(client_id, label, address_line1, address_line2, postal_code, city, access_notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [id, b.label, b.address_line1, b.address_line2, b.postal_code, b.city, b.access_notes])).rows[0];
  });
  app.put('/:id/addresses/:aid', write, async (req) => {
    const { id, aid } = z.object({ id: z.string().uuid(), aid: z.string().uuid() }).parse(req.params);
    const b = addressSchema.parse(req.body);
    const r = await db.query('UPDATE client_site_address SET label=$3, address_line1=$4, address_line2=$5, postal_code=$6, city=$7, access_notes=$8 WHERE id=$2 AND client_id=$1 RETURNING *',
      [id, aid, b.label, b.address_line1, b.address_line2, b.postal_code, b.city, b.access_notes]);
    if (!r.rows[0]) throw new HttpError(404, 'Adresse introuvable.');
    return r.rows[0];
  });
  app.delete('/:id/addresses/:aid', write, async (req) => {
    const { id, aid } = z.object({ id: z.string().uuid(), aid: z.string().uuid() }).parse(req.params);
    await db.query('DELETE FROM client_site_address WHERE id=$2 AND client_id=$1', [id, aid]);
    return { ok: true };
  });

  // ---- Notes, appels, comptes rendus, relances ----
  app.post('/:id/activities', write, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = activitySchema.parse(req.body);
    await ensureClient(id);
    const r = (await db.query('INSERT INTO client_activity(client_id, kind, body, due_date, assigned_to, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [id, b.kind, b.body, b.kind === 'relance' ? b.due_date : null, b.assigned_to ?? null, req.user!.id])).rows[0];
    return r;
  });
  app.patch('/:id/activities/:aid', write, async (req) => {
    const { id, aid } = z.object({ id: z.string().uuid(), aid: z.string().uuid() }).parse(req.params);
    const b = z.object({ done: z.boolean().optional(), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body);
    const r = await db.query(
      `UPDATE client_activity SET done_at = CASE WHEN $3::boolean IS NULL THEN done_at WHEN $3 THEN now() ELSE NULL END,
              due_date = COALESCE($4::date, due_date) WHERE id=$2 AND client_id=$1 AND kind='relance' RETURNING *`,
      [id, aid, b.done ?? null, b.due_date ?? null]);
    if (!r.rows[0]) throw new HttpError(404, 'Relance introuvable.');
    return r.rows[0];
  });

  // ---- Pièces jointes ----
  app.post('/:id/attachments', write, async (req) => {
    const { id } = idParam.parse(req.params);
    await ensureClient(id);
    const { buffer, filename } = await readUpload(req, cfg.MAX_UPLOAD_MB);
    const f = await storeFile(db, cfg.STORAGE_DIR, { buffer, originalName: filename, category: 'piece_jointe', userId: req.user!.id, maxBytes: cfg.MAX_UPLOAD_MB * 1024 * 1024 });
    await db.query('INSERT INTO client_attachment(client_id, file_id, label) VALUES ($1,$2,$3)', [id, f.id, filename.slice(0, 150)]);
    await audit(db, { userId: req.user!.id, action: 'client.attachment_add', entity: 'client', entityId: id, details: { fichier: filename }, ip: req.ip });
    return { id: f.id };
  });
  app.get('/:id/attachments/:fid', read, async (req, reply) => {
    const { id, fid } = z.object({ id: z.string().uuid(), fid: z.string().uuid() }).parse(req.params);
    if (!(await db.query('SELECT 1 FROM client_attachment WHERE client_id=$1 AND file_id=$2', [id, fid])).rowCount) throw new HttpError(404, 'Fichier introuvable.');
    const f = await readStoredFile(db, cfg.STORAGE_DIR, fid);
    if (!f) throw new HttpError(404, 'Fichier introuvable.');
    // Téléchargement forcé : jamais d'affichage HTML d'un fichier importé
    return reply.type(f.meta.mime_type).header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.meta.original_name)}`)
      .header('Content-Security-Policy', "default-src 'none'").send(f.buffer);
  });
  app.delete('/:id/attachments/:fid', write, async (req) => {
    const { id, fid } = z.object({ id: z.string().uuid(), fid: z.string().uuid() }).parse(req.params);
    await db.query('DELETE FROM client_attachment WHERE client_id=$1 AND file_id=$2', [id, fid]);
    await audit(db, { userId: req.user!.id, action: 'client.attachment_remove', entity: 'client', entityId: id, details: { file_id: fid }, ip: req.ip });
    return { ok: true };
  });

  // ---- Export / import ----
  const XCOLS = [
    { header: 'Type', key: 'kind', note: CLIENT_KINDS.join(', ') }, { header: 'Statut', key: 'status', note: 'client ou prospect' },
    { header: 'Nom', key: 'name', width: 30 }, { header: 'SIRET', key: 'siret' }, { header: 'TVA', key: 'vat_number' },
    { header: 'E-mail', key: 'email', width: 24 }, { header: 'Téléphone', key: 'phone' }, { header: 'Adresse', key: 'address_line1', width: 30 },
    { header: 'Complément', key: 'address_line2' }, { header: 'Code postal', key: 'postal_code', width: 10 }, { header: 'Ville', key: 'city' },
    { header: 'Pays', key: 'country' }, { header: 'Notes', key: 'notes', width: 30 },
    { header: 'Contact nom', key: 'contact_nom' }, { header: 'Contact fonction', key: 'contact_fonction' },
    { header: 'Contact e-mail', key: 'contact_email' }, { header: 'Contact téléphone', key: 'contact_telephone' },
  ];
  app.get('/export.xlsx', read, async (req, reply) => {
    const { rows } = await db.query(
      `SELECT c.*, k.full_name AS contact_nom, k.job_title AS contact_fonction, k.email AS contact_email, k.phone AS contact_telephone
         FROM client c LEFT JOIN LATERAL (SELECT * FROM client_contact WHERE client_id=c.id ORDER BY is_primary DESC, created_at LIMIT 1) k ON true
        WHERE NOT c.is_archived ORDER BY lower(c.name)`);
    const buf = await writeXlsx([{ name: 'Clients', columns: XCOLS, rows }]);
    await audit(db, { userId: req.user!.id, action: 'client.export', details: { nb: rows.length }, ip: req.ip });
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="clients-nivard-${new Date().toISOString().slice(0, 10)}.xlsx"`).send(buf);
  });

  /** Import Excel/CSV : doublons (même nom + code postal, ou même SIRET) ignorés et signalés ; tout ou rien en cas d'erreur. */
  app.post('/import', write, async (req) => {
    const { dryRun } = z.object({ dryRun: z.enum(['0', '1']).default('1') }).parse(req.query);
    const { buffer, filename } = await readUpload(req, cfg.MAX_UPLOAD_MB);
    const sheets = await readTabular(buffer, filename);
    const rows = sheets.clients ?? sheets.csv ?? Object.values(sheets)[0] ?? [];
    if (!rows.length) throw new HttpError(400, 'Aucune ligne trouvée.');
    if (rows.length > 10000) throw new HttpError(400, 'Trop de lignes (10 000 maximum).');
    const errors: { row: string; message: string }[] = [];
    const skipped: { row: string; message: string }[] = [];
    let created = 0;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      for (const r of rows) {
        const g = (...k: string[]) => k.map((x) => r[x]).find((v) => v !== undefined && v !== '') ?? '';
        await client.query('SAVEPOINT ligne');
        try {
          const kind = KIND_ALIASES[key(g('type', 'kind'))] ?? (g('type', 'kind') === '' ? 'entreprise' : undefined);
          if (!kind) throw new Error(`type « ${g('type')} » inconnu`);
          const b = clientSchema.parse({
            kind, status: key(g('statut', 'status')) === 'prospect' ? 'prospect' : 'client', name: g('nom', 'name', 'raison_sociale'),
            siret: g('siret', 'siren'), vat_number: g('tva', 'vat_number', 'n_tva'), email: g('e_mail', 'email', 'mail'), phone: g('telephone', 'tel', 'phone'),
            address_line1: g('adresse', 'address_line1'), address_line2: g('complement', 'address_line2'), postal_code: g('code_postal', 'cp', 'postal_code'),
            city: g('ville', 'city'), country: g('pays', 'country'), notes: g('notes'),
          });
          const dup = await client.query(
            `SELECT name FROM client WHERE (lower(trim(name))=lower(trim($1)) AND postal_code=$2) OR ($3 <> '' AND siret=$3) LIMIT 1`, [b.name, b.postal_code, b.siret]);
          if (dup.rowCount) { skipped.push({ row: r.__row, message: `${b.name} : déjà présent (${dup.rows[0].name})` }); await client.query('RELEASE SAVEPOINT ligne'); continue; }
          const id = (await client.query(`INSERT INTO client(${COLS.join(',')}, created_by) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(',')}, $${COLS.length + 1}) RETURNING id`,
            [...COLS.map((k) => b[k]), req.user!.id])).rows[0].id;
          const cn = g('contact_nom', 'contact');
          if (cn) {
            const ce = g('contact_e_mail', 'contact_email');
            if (ce && !z.string().email().safeParse(ce).success) throw new Error(`e-mail du contact invalide (${ce})`);
            await client.query('INSERT INTO client_contact(client_id, full_name, job_title, email, phone, is_primary) VALUES ($1,$2,$3,$4,$5,true)',
              [id, cn, g('contact_fonction'), ce, g('contact_telephone', 'contact_tel')]);
          }
          created++;
          await client.query('RELEASE SAVEPOINT ligne');
        } catch (e) {
          await client.query('ROLLBACK TO SAVEPOINT ligne');
          const msg = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')} : ${i.message}`).join(' ; ') : (e as Error).message;
          errors.push({ row: r.__row, message: msg });
        }
      }
      const commit = dryRun === '0' && errors.length === 0;
      if (commit) await audit(client, { userId: req.user!.id, action: 'client.import', details: { fichier: filename, crees: created, ignores: skipped.length }, ip: req.ip });
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return { dryRun: dryRun === '1', committed: commit, created, skipped, errors: errors.slice(0, 500), errorCount: errors.length };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });
};
export default routes;
