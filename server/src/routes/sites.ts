import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { nextDocumentNumber } from '../sequences.js';
import { storeFile, readStoredFile } from '../files.js';
import { numField } from '../prices.js';
import { siteFinance, siteDelays } from '../sites.js';

const date = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'), z.literal(''), z.null()]).optional().transform((v) => v || null);
const txt = (max = 300) => z.string().trim().max(max).default('');
const STATUSES = ['preparation', 'en_cours', 'suspendu', 'termine'] as const;

export const siteSchema = z.object({
  name: z.string().trim().min(2, 'Nom obligatoire').max(200),
  client_id: z.string().uuid('Client obligatoire'),
  site_type: txt(100), trade_code: z.string().max(10).nullable().optional().transform((v) => v || null),
  address_line1: txt(), address_line2: txt(), postal_code: txt(10), city: txt(100), access_notes: txt(2000),
  project_owner: txt(200), project_manager: txt(200), manager_id: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  status: z.enum(STATUSES).default('preparation'),
  planned_start: date, planned_end: date, actual_start: date, actual_end: date, reception_date: date,
  progress_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
  notes: txt(10000),
}).refine((s) => !s.planned_start || !s.planned_end || s.planned_end >= s.planned_start, { message: 'La fin prévue doit suivre le début', path: ['planned_end'] });
const COLS = ['name', 'client_id', 'site_type', 'trade_code', 'address_line1', 'address_line2', 'postal_code', 'city', 'access_notes', 'project_owner', 'project_manager',
  'manager_id', 'status', 'planned_start', 'planned_end', 'actual_start', 'actual_end', 'reception_date', 'progress_pct', 'notes'] as const;

const taskSchema = z.object({
  title: z.string().trim().min(1, 'Intitulé obligatoire').max(300), start_date: date, end_date: date,
  planned_hours: numField({ min: 0 }).transform((v) => v ?? '0'), progress_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
  is_milestone: z.boolean().default(false), assignee: txt(150), sort: z.coerce.number().int().default(0),
}).refine((t) => !t.start_date || !t.end_date || t.end_date >= t.start_date, { message: 'La fin doit suivre le début', path: ['end_date'] });

const expenseSchema = z.object({
  category: z.enum(['materiau', 'materiel', 'transport', 'evacuation', 'sous_traitance', 'frais']),
  label: z.string().trim().min(1, 'Libellé obligatoire').max(300), supplier_id: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  amount_ht: numField().refine((v) => v !== null && Number(v) !== 0, 'Montant obligatoire'), spent_on: date,
});

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('sites.read') };
  const write = { preHandler: app.requirePerm('sites.write') };
  const idp = z.object({ id: z.string().uuid() });
  const canCost = (req: FastifyRequest) => req.perms.has('prices.cost.read');
  async function ensureSite(id: string) {
    const s = (await db.query('SELECT * FROM site WHERE id=$1', [id])).rows[0];
    if (!s) throw new HttpError(404, 'Chantier introuvable.');
    return s;
  }

  app.get('/', read, async (req) => {
    const q = z.object({
      q: z.string().max(100).optional(), status: z.enum(STATUSES).optional(), client_id: z.string().uuid().optional(), trade: z.string().max(10).optional(),
      manager_id: z.string().uuid().optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(500).default(200),
    }).parse(req.query);
    const where: string[] = ['true']; const p: unknown[] = [];
    if (q.q) { p.push(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(s.code ILIKE $${p.length} OR s.name ILIKE $${p.length} OR s.city ILIKE $${p.length} OR c.name ILIKE $${p.length})`); }
    if (q.status) { p.push(q.status); where.push(`s.status=$${p.length}`); }
    if (q.client_id) { p.push(q.client_id); where.push(`s.client_id=$${p.length}`); }
    if (q.trade) { p.push(q.trade); where.push(`s.trade_code=$${p.length}`); }
    if (q.manager_id) { p.push(q.manager_id); where.push(`s.manager_id=$${p.length}`); }
    p.push(q.pageSize, (q.page - 1) * q.pageSize);
    const { rows } = await db.query(
      `SELECT s.id, s.code, s.name, s.status, s.city, s.planned_start, s.planned_end, s.progress_pct, s.client_id, c.name AS client_name, u.full_name AS manager_name,
              (SELECT COALESCE(sum(amount),0) FROM site_budget b WHERE b.site_id=s.id AND b.category='vente') AS sale_ht,
              (s.status <> 'termine' AND s.planned_end < current_date) AS is_late,
              (SELECT count(*) FROM site_task t WHERE t.site_id=s.id AND t.end_date < current_date AND t.progress_pct < 100) AS late_tasks,
              (SELECT count(*) FROM site_entry e WHERE e.site_id=s.id AND e.kind='reserve' AND e.status='ouverte') AS open_reserves
         FROM site s JOIN client c ON c.id=s.client_id LEFT JOIN app_user u ON u.id=s.manager_id
        WHERE ${where.join(' AND ')} ORDER BY s.planned_start NULLS LAST, s.code LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    return { rows: rows.map((r) => (canCost(req) ? r : { ...r, sale_ht: undefined })) };
  });

  app.get('/planning', read, async (req) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    const sites = (await db.query(
      `SELECT id, code, name, status, planned_start, planned_end, actual_start, actual_end, progress_pct FROM site
        WHERE status <> 'termine' OR COALESCE(actual_end, planned_end) >= $1::date ORDER BY planned_start NULLS LAST`, [q.from])).rows
      .filter((s) => !s.planned_start || s.planned_start <= q.to);
    const tasks = (await db.query(
      `SELECT id, site_id, title, start_date, end_date, progress_pct, is_milestone FROM site_task
        WHERE site_id = ANY($1) AND (end_date IS NULL OR end_date >= $2::date) AND (start_date IS NULL OR start_date <= $3::date) ORDER BY sort, start_date`,
      [sites.map((s) => s.id), q.from, q.to])).rows;
    return { sites, tasks };
  });

  app.post('/', write, async (req) => {
    const b = siteSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const code = await nextDocumentNumber(tx, 'chantier');
      const r = (await tx.query(`INSERT INTO site(code, ${COLS.join(',')}, created_by) VALUES ($1, ${COLS.map((_, i) => `$${i + 2}`).join(',')}, $${COLS.length + 2}) RETURNING *`,
        [code, ...COLS.map((k) => b[k]), req.user!.id])).rows[0];
      await audit(tx, { userId: req.user!.id, action: 'site.create', entity: 'site', entityId: r.id, details: { code }, ip: req.ip });
      return r;
    });
  });

  app.get('/:id', read, async (req) => {
    const { id } = idp.parse(req.params);
    const s = (await db.query(`SELECT s.*, c.name AS client_name, q.number AS quote_number, u.full_name AS manager_name
      FROM site s JOIN client c ON c.id=s.client_id LEFT JOIN quote q ON q.id=s.quote_id LEFT JOIN app_user u ON u.id=s.manager_id WHERE s.id=$1`, [id])).rows[0];
    if (!s) throw new HttpError(404, 'Chantier introuvable.');
    const [tasks, budget, delays] = await Promise.all([
      db.query('SELECT * FROM site_task WHERE site_id=$1 ORDER BY sort, start_date NULLS LAST, created_at', [id]),
      canCost(req) ? db.query(`SELECT b.*, v.amendment_number FROM site_budget b LEFT JOIN quote_version v ON v.id=b.quote_version_id WHERE b.site_id=$1 ORDER BY b.created_at`, [id]) : Promise.resolve({ rows: [] }),
      siteDelays(db, id),
    ]);
    const finance = canCost(req) ? await siteFinance(db, id) : null;
    const counts = (await db.query(`SELECT kind, count(*) n FROM site_entry WHERE site_id=$1 GROUP BY kind`, [id])).rows;
    return { ...s, tasks: tasks.rows, budget_lines: budget.rows, finance, delays, entry_counts: Object.fromEntries(counts.map((c) => [c.kind, c.n])) };
  });

  app.put('/:id', write, async (req) => {
    const { id } = idp.parse(req.params);
    const b = siteSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const cur = (await tx.query('SELECT * FROM site WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw new HttpError(404, 'Chantier introuvable.');
      // Dates réelles posées automatiquement au changement de statut si non saisies
      const today = new Date().toISOString().slice(0, 10);
      if (b.status === 'en_cours' && !b.actual_start) b.actual_start = cur.actual_start ?? today;
      if (b.status === 'termine' && !b.actual_end) b.actual_end = cur.actual_end ?? today;
      if (b.status === 'termine' && Number(b.progress_pct) < 100) b.progress_pct = '100';
      const r = (await tx.query(`UPDATE site SET ${COLS.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...COLS.map((k) => b[k])])).rows[0];
      if (cur.status !== b.status) await audit(tx, { userId: req.user!.id, action: 'site.status', entity: 'site', entityId: id, details: { de: cur.status, vers: b.status }, ip: req.ip });
      return r;
    });
  });

  app.patch('/:id/status', write, async (req) => {
    const { id } = idp.parse(req.params);
    const { status } = z.object({ status: z.enum(STATUSES) }).parse(req.body);
    const cur = await ensureSite(id);
    const today = new Date().toISOString().slice(0, 10);
    await db.query(`UPDATE site SET status=$2, actual_start = CASE WHEN $2='en_cours' THEN COALESCE(actual_start, $3::date) ELSE actual_start END,
      actual_end = CASE WHEN $2='termine' THEN COALESCE(actual_end, $3::date) ELSE actual_end END,
      progress_pct = CASE WHEN $2='termine' THEN 100 ELSE progress_pct END, updated_at=now() WHERE id=$1`, [id, status, today]);
    await audit(db, { userId: req.user!.id, action: 'site.status', entity: 'site', entityId: id, details: { de: cur.status, vers: status }, ip: req.ip });
    return { ok: true };
  });

  app.get('/:id/finance', { preHandler: app.requirePerm('sites.read', 'prices.cost.read') }, async (req) => {
    const { id } = idp.parse(req.params);
    await ensureSite(id);
    return siteFinance(db, id);
  });

  app.post('/:id/budget', { preHandler: app.requirePerm('sites.write', 'prices.cost.read') }, async (req) => {
    const { id } = idp.parse(req.params);
    const b = z.object({
      category: z.enum(['materiau', 'main_oeuvre', 'materiel', 'transport', 'evacuation', 'sous_traitance', 'frais', 'vente']),
      amount: numField().refine((v) => v !== null, 'Montant obligatoire'), hours: numField().transform((v) => v ?? '0'), label: z.string().trim().min(3, 'Motif obligatoire').max(300),
    }).parse(req.body);
    await ensureSite(id);
    const r = (await db.query(`INSERT INTO site_budget(site_id, source, category, amount, hours, label, created_by) VALUES ($1,'ajustement',$2,$3,$4,$5,$6) RETURNING *`,
      [id, b.category, b.amount, b.hours, b.label, req.user!.id])).rows[0];
    await audit(db, { userId: req.user!.id, action: 'site.budget_adjust', entity: 'site', entityId: id, details: b, ip: req.ip });
    return r;
  });

  // ---- Tâches / jalons ----
  app.post('/:id/tasks', write, async (req) => {
    const { id } = idp.parse(req.params);
    const b = taskSchema.parse(req.body);
    await ensureSite(id);
    return (await db.query(`INSERT INTO site_task(site_id, title, start_date, end_date, planned_hours, progress_pct, is_milestone, assignee, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [id, b.title, b.start_date, b.end_date, b.planned_hours, b.progress_pct, b.is_milestone, b.assignee, b.sort])).rows[0];
  });
  app.put('/:id/tasks/:tid', write, async (req) => {
    const { id, tid } = z.object({ id: z.string().uuid(), tid: z.string().uuid() }).parse(req.params);
    const b = taskSchema.parse(req.body);
    const r = (await db.query(`UPDATE site_task SET title=$3, start_date=$4, end_date=$5, planned_hours=$6, progress_pct=$7, is_milestone=$8, assignee=$9, sort=$10 WHERE id=$2 AND site_id=$1 RETURNING *`,
      [id, tid, b.title, b.start_date, b.end_date, b.planned_hours, b.progress_pct, b.is_milestone, b.assignee, b.sort])).rows[0];
    if (!r) throw new HttpError(404, 'Tâche introuvable.');
    return r;
  });
  app.delete('/:id/tasks/:tid', write, async (req) => {
    const { id, tid } = z.object({ id: z.string().uuid(), tid: z.string().uuid() }).parse(req.params);
    await db.query('DELETE FROM site_task WHERE id=$2 AND site_id=$1', [id, tid]);
    return { ok: true };
  });

  // ---- Dépenses directes ----
  app.get('/:id/expenses', { preHandler: app.requirePerm('sites.read', 'prices.cost.read') }, async (req) => {
    const { id } = idp.parse(req.params);
    const direct = (await db.query(`SELECT e.*, s.name AS supplier_name, 'depense' AS source FROM site_expense e LEFT JOIN supplier s ON s.id=e.supplier_id WHERE e.site_id=$1 ORDER BY spent_on DESC`, [id])).rows;
    const hasInv = (await db.query(`SELECT to_regclass('supplier_invoice') IS NOT NULL ok`)).rows[0].ok;
    const invoices = hasInv ? (await db.query(
      `SELECT si.id, si.category, 'Facture ' || si.supplier_ref AS label, si.amount_ht, si.invoice_date AS spent_on, s.name AS supplier_name, 'facture_fournisseur' AS source, si.file_id
         FROM supplier_invoice si JOIN supplier s ON s.id=si.supplier_id WHERE si.site_id=$1 AND si.status <> 'annulee' ORDER BY si.invoice_date DESC`, [id])).rows : [];
    return [...direct, ...invoices].sort((a, b) => String(b.spent_on).localeCompare(String(a.spent_on)));
  });
  app.post('/:id/expenses', { preHandler: app.requirePerm('sites.write', 'prices.cost.read') }, async (req) => {
    const { id } = idp.parse(req.params);
    const b = expenseSchema.parse(req.body);
    await ensureSite(id);
    const r = (await db.query(`INSERT INTO site_expense(site_id, category, label, supplier_id, amount_ht, spent_on, created_by) VALUES ($1,$2,$3,$4,$5,COALESCE($6::date,current_date),$7) RETURNING *`,
      [id, b.category, b.label, b.supplier_id, b.amount_ht, b.spent_on, req.user!.id])).rows[0];
    await audit(db, { userId: req.user!.id, action: 'site.expense_add', entity: 'site', entityId: id, details: { label: b.label, amount_ht: b.amount_ht }, ip: req.ip });
    return r;
  });
  app.delete('/:id/expenses/:eid', { preHandler: app.requirePerm('sites.write', 'prices.cost.read') }, async (req) => {
    const { id, eid } = z.object({ id: z.string().uuid(), eid: z.string().uuid() }).parse(req.params);
    const r = await db.query('DELETE FROM site_expense WHERE id=$2 AND site_id=$1 RETURNING label, amount_ht', [id, eid]);
    if (r.rowCount) await audit(db, { userId: req.user!.id, action: 'site.expense_delete', entity: 'site', entityId: id, details: r.rows[0], ip: req.ip });
    return { ok: true };
  });

  // ---- Journal : comptes rendus, incidents, réserves, photos, documents ----
  const entrySchema = z.object({
    kind: z.enum(['compte_rendu', 'incident', 'reserve', 'photo', 'document']), title: txt(300), body: txt(20000), entry_date: date,
    phase: z.enum(['avant', 'pendant', 'apres']).nullable().optional().transform((v) => v ?? null),
    doc_category: txt(100), include_doe: z.coerce.boolean().default(false), location: txt(300),
  });
  app.get('/:id/entries', read, async (req) => {
    const { id } = idp.parse(req.params);
    const { kind } = z.object({ kind: z.string().max(20).optional() }).parse(req.query);
    return (await db.query(`SELECT e.*, f.original_name, f.mime_type, u.full_name AS author_name FROM site_entry e LEFT JOIN stored_file f ON f.id=e.file_id
      LEFT JOIN app_user u ON u.id=e.created_by WHERE e.site_id=$1 AND ($2::text IS NULL OR e.kind=$2) ORDER BY e.entry_date DESC, e.created_at DESC`, [id, kind ?? null])).rows;
  });
  app.post('/:id/entries', write, async (req) => {
    const { id } = idp.parse(req.params);
    await ensureSite(id);
    let fields: Record<string, unknown>, fileId: string | null = null;
    if (req.isMultipart()) {
      const parts = req.parts();
      fields = {};
      for await (const part of parts) {
        if (part.type === 'file') {
          const buffer = await part.toBuffer();
          if (part.file.truncated) throw new HttpError(400, 'Fichier trop volumineux.');
          fileId = (await storeFile(db, cfg.STORAGE_DIR, { buffer, originalName: part.filename, category: 'piece_jointe', userId: req.user!.id, maxBytes: cfg.MAX_UPLOAD_MB * 1024 * 1024 })).id;
        } else fields[part.fieldname] = part.value;
      }
    } else fields = req.body as Record<string, unknown>;
    const b = entrySchema.parse(fields);
    if ((b.kind === 'photo' || b.kind === 'document') && !fileId) throw new HttpError(400, 'Joignez un fichier.');
    if (b.kind !== 'photo' && b.kind !== 'document' && !b.body && !b.title) throw new HttpError(400, 'Texte obligatoire.');
    const r = (await db.query(`INSERT INTO site_entry(site_id, kind, title, body, entry_date, phase, doc_category, include_doe, location, status, file_id, created_by)
      VALUES ($1,$2,$3,$4,COALESCE($5::date,current_date),$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [id, b.kind, b.title, b.body, b.entry_date, b.phase, b.doc_category, b.include_doe, b.location, b.kind === 'reserve' ? 'ouverte' : null, fileId, req.user!.id])).rows[0];
    await audit(db, { userId: req.user!.id, action: `site.entry_${b.kind}`, entity: 'site', entityId: id, ip: req.ip });
    return r;
  });
  app.patch('/:id/entries/:eid', write, async (req) => {
    const { id, eid } = z.object({ id: z.string().uuid(), eid: z.string().uuid() }).parse(req.params);
    const b = z.object({ lifted: z.boolean().optional(), include_doe: z.boolean().optional(), lifted_at: date }).parse(req.body);
    const r = (await db.query(`UPDATE site_entry SET
        status = CASE WHEN kind='reserve' AND $3::boolean IS NOT NULL THEN (CASE WHEN $3 THEN 'levee' ELSE 'ouverte' END) ELSE status END,
        lifted_at = CASE WHEN kind='reserve' AND $3::boolean IS NOT NULL THEN (CASE WHEN $3 THEN COALESCE($5::date, current_date) ELSE NULL END) ELSE lifted_at END,
        include_doe = COALESCE($4, include_doe) WHERE id=$2 AND site_id=$1 RETURNING *`, [id, eid, b.lifted ?? null, b.include_doe ?? null, b.lifted_at])).rows[0];
    if (!r) throw new HttpError(404, 'Élément introuvable.');
    if (b.lifted !== undefined) await audit(db, { userId: req.user!.id, action: b.lifted ? 'site.reserve_lift' : 'site.reserve_reopen', entity: 'site', entityId: id, details: { reserve: eid }, ip: req.ip });
    return r;
  });
  app.delete('/:id/entries/:eid', write, async (req) => {
    const { id, eid } = z.object({ id: z.string().uuid(), eid: z.string().uuid() }).parse(req.params);
    await db.query('DELETE FROM site_entry WHERE id=$2 AND site_id=$1', [id, eid]);
    await audit(db, { userId: req.user!.id, action: 'site.entry_delete', entity: 'site', entityId: id, details: { entry: eid }, ip: req.ip });
    return { ok: true };
  });
  app.get('/:id/entries/:eid/file', read, async (req, reply) => {
    const { id, eid } = z.object({ id: z.string().uuid(), eid: z.string().uuid() }).parse(req.params);
    const e = (await db.query('SELECT file_id FROM site_entry WHERE id=$2 AND site_id=$1', [id, eid])).rows[0];
    if (!e?.file_id) throw new HttpError(404, 'Fichier introuvable.');
    const f = (await readStoredFile(db, cfg.STORAGE_DIR, e.file_id))!;
    const inline = f.meta.mime_type.startsWith('image/') || f.meta.mime_type === 'application/pdf';
    return reply.type(f.meta.mime_type).header('Content-Security-Policy', "default-src 'none'; img-src 'self'")
      .header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.meta.original_name)}`).send(f.buffer);
  });
};
export default routes;
