import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { numField } from '../prices.js';
import { timesheetCost } from '../sites.js';
import { writeXlsx } from '../excel.js';

const hours = numField({ min: 0, max: 24 }).transform((v) => v ?? '0');
const entrySchema = z.object({
  site_id: z.string().uuid('Chantier obligatoire'), employee_id: z.string().uuid('Salarié obligatoire'),
  work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'),
  hours_normal: hours, hours_overtime: hours, hours_travel: hours,
  task_id: z.string().uuid().nullable().optional().transform((v) => v ?? null), task_label: z.string().trim().max(300).default(''),
  comment: z.string().trim().max(1000).default(''),
}).refine((e) => Number(e.hours_normal) + Number(e.hours_overtime) + Number(e.hours_travel) > 0, { message: 'Saisissez au moins une heure', path: ['hours_normal'] });

/** Salariés : fiche et coût horaire chargé. Heures : saisie, validation, export. */
export const employeesRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const canCost = (req: FastifyRequest) => req.perms.has('prices.cost.read');
  const schema = z.object({
    full_name: z.string().trim().min(2, 'Nom obligatoire').max(150), job_title: z.string().trim().max(100).default(''),
    hourly_cost: numField({ min: 0, max: 500 }).refine((v) => v !== null, 'Coût horaire obligatoire'),
    user_id: z.string().uuid().nullable().optional().transform((v) => v ?? null), is_active: z.boolean().default(true),
  });
  app.get('/', { preHandler: app.requirePerm('timesheets.write') }, async (req) => {
    const rows = (await db.query(`SELECT e.*, u.email AS user_email FROM employee e LEFT JOIN app_user u ON u.id=e.user_id ORDER BY e.is_active DESC, e.full_name`)).rows;
    return rows.map((r) => (canCost(req) ? r : { ...r, hourly_cost: undefined }));
  });
  app.post('/', { preHandler: app.requirePerm('timesheets.validate', 'prices.cost.read') }, async (req) => {
    const b = schema.parse(req.body);
    const r = (await db.query('INSERT INTO employee(full_name, job_title, hourly_cost, user_id, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.full_name, b.job_title, b.hourly_cost, b.user_id, b.is_active])).rows[0];
    await audit(db, { userId: req.user!.id, action: 'employee.create', entity: 'employee', entityId: r.id, details: { name: b.full_name }, ip: req.ip });
    return r;
  });
  app.put('/:id', { preHandler: app.requirePerm('timesheets.validate', 'prices.cost.read') }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = schema.parse(req.body);
    const r = (await db.query('UPDATE employee SET full_name=$2, job_title=$3, hourly_cost=$4, user_id=$5, is_active=$6 WHERE id=$1 RETURNING *', [id, b.full_name, b.job_title, b.hourly_cost, b.user_id, b.is_active])).rows[0];
    if (!r) throw new HttpError(404, 'Salarié introuvable.');
    // Le nouveau coût horaire ne s'applique qu'aux heures saisies ensuite (coût figé à la saisie)
    await audit(db, { userId: req.user!.id, action: 'employee.update', entity: 'employee', entityId: id, details: { hourly_cost: b.hourly_cost }, ip: req.ip });
    return r;
  });
};

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const canCost = (req: FastifyRequest) => req.perms.has('prices.cost.read');
  const canValidate = (req: FastifyRequest) => req.perms.has('timesheets.validate');

  /** Un salarié lié à un compte ne peut saisir que ses propres heures, sauf droit de validation. */
  async function checkEmployeeScope(req: FastifyRequest, employeeId: string) {
    if (canValidate(req)) return;
    const own = (await db.query('SELECT id FROM employee WHERE user_id=$1', [req.user!.id])).rows[0];
    if (own && own.id !== employeeId) throw new HttpError(403, 'Vous ne pouvez saisir que vos propres heures.');
  }

  app.get('/', { preHandler: app.requirePerm('timesheets.write') }, async (req) => {
    const q = z.object({
      site_id: z.string().uuid().optional(), employee_id: z.string().uuid().optional(), status: z.enum(['declare', 'valide', 'refuse']).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).parse(req.query);
    const w: string[] = ['true']; const p: unknown[] = [];
    for (const [k, col] of [['site_id', 't.site_id'], ['employee_id', 't.employee_id'], ['status', 't.status']] as const) if (q[k]) { p.push(q[k]); w.push(`${col}=$${p.length}`); }
    if (q.from) { p.push(q.from); w.push(`t.work_date >= $${p.length}`); }
    if (q.to) { p.push(q.to); w.push(`t.work_date <= $${p.length}`); }
    const rows = (await db.query(
      `SELECT t.*, e.full_name AS employee_name, s.code AS site_code, s.name AS site_name, k.title AS task_title, v.full_name AS validated_by_name
         FROM timesheet t JOIN employee e ON e.id=t.employee_id JOIN site s ON s.id=t.site_id LEFT JOIN site_task k ON k.id=t.task_id LEFT JOIN app_user v ON v.id=t.validated_by
        WHERE ${w.join(' AND ')} ORDER BY t.work_date DESC, e.full_name LIMIT 2000`, p)).rows;
    return rows.map((r) => (canCost(req) ? r : { ...r, hourly_cost: undefined, cost: undefined }));
  });

  async function dayTotal(tx: import('../db.js').Tx, employeeId: string, day: string, excludeId?: string) {
    return Number((await tx.query(`SELECT COALESCE(sum(hours_normal+hours_overtime+hours_travel),0) h FROM timesheet WHERE employee_id=$1 AND work_date=$2 AND status<>'refuse' AND id IS DISTINCT FROM $3`,
      [employeeId, day, excludeId ?? null])).rows[0].h);
  }

  app.post('/', { preHandler: app.requirePerm('timesheets.write') }, async (req) => {
    const b = entrySchema.parse(req.body);
    await checkEmployeeScope(req, b.employee_id);
    return withTx(db, async (tx) => {
      const emp = (await tx.query('SELECT * FROM employee WHERE id=$1 AND is_active FOR SHARE', [b.employee_id])).rows[0];
      if (!emp) throw new HttpError(400, 'Salarié inconnu ou inactif.');
      const site = (await tx.query('SELECT status FROM site WHERE id=$1', [b.site_id])).rows[0];
      if (!site) throw new HttpError(400, 'Chantier inconnu.');
      if (site.status === 'termine') throw new HttpError(400, 'Chantier terminé : saisie d\'heures impossible.');
      if (b.work_date > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) throw new HttpError(400, 'Date dans le futur.');
      const total = await dayTotal(tx, b.employee_id, b.work_date) + Number(b.hours_normal) + Number(b.hours_overtime) + Number(b.hours_travel);
      if (total > 24) throw new HttpError(400, `Plus de 24 h saisies pour ${emp.full_name} le ${b.work_date}.`);
      const mult = (await tx.query('SELECT overtime_multiplier FROM company_settings WHERE id=1')).rows[0].overtime_multiplier;
      const cost = timesheetCost(b, emp.hourly_cost, mult);
      return (await tx.query(
        `INSERT INTO timesheet(site_id, employee_id, task_id, work_date, hours_normal, hours_overtime, hours_travel, task_label, comment, hourly_cost, overtime_mult, cost, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, status`,
        [b.site_id, b.employee_id, b.task_id, b.work_date, b.hours_normal, b.hours_overtime, b.hours_travel, b.task_label, b.comment, emp.hourly_cost, mult, cost, req.user!.id])).rows[0];
    });
  });

  app.put('/:id', { preHandler: app.requirePerm('timesheets.write') }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = entrySchema.parse(req.body);
    await checkEmployeeScope(req, b.employee_id);
    return withTx(db, async (tx) => {
      const cur = (await tx.query('SELECT * FROM timesheet WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw new HttpError(404, 'Saisie introuvable.');
      if (cur.status === 'valide') throw new HttpError(409, 'Heures validées : modification impossible (demandez au valideur de les repasser en « déclarées »).');
      const emp = (await tx.query('SELECT * FROM employee WHERE id=$1', [b.employee_id])).rows[0];
      const total = await dayTotal(tx, b.employee_id, b.work_date, id) + Number(b.hours_normal) + Number(b.hours_overtime) + Number(b.hours_travel);
      if (total > 24) throw new HttpError(400, `Plus de 24 h saisies pour ${emp.full_name} le ${b.work_date}.`);
      const cost = timesheetCost(b, emp.hourly_cost, cur.overtime_mult);
      await tx.query(`UPDATE timesheet SET site_id=$2, employee_id=$3, task_id=$4, work_date=$5, hours_normal=$6, hours_overtime=$7, hours_travel=$8, task_label=$9, comment=$10,
        hourly_cost=$11, cost=$12, status='declare' WHERE id=$1`,
        [id, b.site_id, b.employee_id, b.task_id, b.work_date, b.hours_normal, b.hours_overtime, b.hours_travel, b.task_label, b.comment, emp.hourly_cost, cost]);
      return { ok: true };
    });
  });

  app.delete('/:id', { preHandler: app.requirePerm('timesheets.write') }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const cur = (await db.query('SELECT * FROM timesheet WHERE id=$1', [id])).rows[0];
    if (!cur) throw new HttpError(404, 'Saisie introuvable.');
    if (cur.status === 'valide') throw new HttpError(409, 'Heures validées : suppression impossible.');
    await checkEmployeeScope(req, cur.employee_id);
    await db.query('DELETE FROM timesheet WHERE id=$1', [id]);
    return { ok: true };
  });

  app.post('/validate', { preHandler: app.requirePerm('timesheets.validate') }, async (req) => {
    const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(2000), action: z.enum(['valider', 'refuser', 'devalider']), comment: z.string().max(500).default('') }).parse(req.body);
    const to = { valider: 'valide', refuser: 'refuse', devalider: 'declare' }[b.action];
    const from = b.action === 'devalider' ? ['valide'] : ['declare', 'refuse'];
    const r = await db.query(
      `UPDATE timesheet SET status=$2, validated_by=CASE WHEN $2='declare' THEN NULL ELSE $3::uuid END, validated_at=CASE WHEN $2='declare' THEN NULL ELSE now() END,
              comment=CASE WHEN $4 <> '' THEN $4 ELSE comment END WHERE id = ANY($1) AND status = ANY($5)`, [b.ids, to, req.user!.id, b.comment, from]);
    await audit(db, { userId: req.user!.id, action: `timesheet.${b.action}`, details: { nb: r.rowCount }, ip: req.ip });
    return { updated: r.rowCount };
  });

  app.get('/export.xlsx', { preHandler: app.requirePerm('timesheets.validate') }, async (req, reply) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), status: z.enum(['declare', 'valide', 'refuse']).optional() }).parse(req.query);
    const rows = (await db.query(
      `SELECT to_char(t.work_date,'DD/MM/YYYY') AS date, e.full_name AS salarie, s.code AS chantier, s.name AS chantier_nom, COALESCE(k.title, t.task_label) AS tache,
              t.hours_normal AS normales, t.hours_overtime AS supp, t.hours_travel AS trajet, t.status AS statut, t.hourly_cost AS taux, t.cost AS cout
         FROM timesheet t JOIN employee e ON e.id=t.employee_id JOIN site s ON s.id=t.site_id LEFT JOIN site_task k ON k.id=t.task_id
        WHERE t.work_date BETWEEN $1 AND $2 AND ($3::text IS NULL OR t.status=$3) ORDER BY e.full_name, t.work_date`, [q.from, q.to, q.status ?? null])).rows;
    const cost = canCost(req);
    const buf = await writeXlsx([{ name: 'Heures', rows, columns: [
      { header: 'Date', key: 'date', width: 11 }, { header: 'Salarié', key: 'salarie', width: 22 }, { header: 'Chantier', key: 'chantier', width: 13 },
      { header: 'Nom du chantier', key: 'chantier_nom', width: 28 }, { header: 'Tâche', key: 'tache', width: 24 },
      { header: 'H. normales', key: 'normales', num: true }, { header: 'H. supp.', key: 'supp', num: true }, { header: 'H. trajet', key: 'trajet', num: true },
      { header: 'Statut', key: 'statut' }, ...(cost ? [{ header: 'Coût horaire', key: 'taux', num: true }, { header: 'Coût', key: 'cout', num: true }] : []),
    ] }]);
    await audit(db, { userId: req.user!.id, action: 'timesheet.export', details: q, ip: req.ip });
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="heures-${q.from}-${q.to}.xlsx"`).send(buf);
  });
};
export default routes;
