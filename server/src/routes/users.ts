import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { hashPassword, validatePasswordPolicy, revokeAllSessions } from '../auth.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { withTx } from '../db.js';
import { ROLES, ROLE_LABELS, PERMISSIONS } from '../permissions.js';

const USER_COLS = 'id, email, full_name, role, is_active, must_change_pwd, last_login_at, locked_until, hourly_cost, created_at';

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const guard = { preHandler: app.requirePerm('users.manage') };

  app.get('/', guard, async () => {
    const { rows } = await db.query(`SELECT ${USER_COLS} FROM app_user ORDER BY is_active DESC, full_name`);
    return rows;
  });

  app.post('/', guard, async (req) => {
    const b = z.object({
      email: z.string().trim().email('E-mail invalide').max(200),
      full_name: z.string().trim().min(2, 'Nom obligatoire').max(150),
      role: z.enum(ROLES),
      password: z.string().max(200),
    }).parse(req.body);
    const policy = validatePasswordPolicy(b.password);
    if (policy) throw new HttpError(400, policy);
    const exists = await db.query('SELECT 1 FROM app_user WHERE lower(email)=lower($1)', [b.email]);
    if (exists.rowCount) throw new HttpError(409, 'Un utilisateur avec cet e-mail existe déjà.');
    const { rows } = await db.query(
      `INSERT INTO app_user(email, full_name, role, password_hash, must_change_pwd) VALUES ($1,$2,$3,$4,true) RETURNING ${USER_COLS}`,
      [b.email, b.full_name, b.role, await hashPassword(b.password)],
    );
    await audit(db, { userId: req.user!.id, action: 'user.create', entity: 'user', entityId: rows[0].id, details: { email: b.email, role: b.role }, ip: req.ip });
    return rows[0];
  });

  app.patch('/:id', guard, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({
      full_name: z.string().trim().min(2).max(150).optional(),
      role: z.enum(ROLES).optional(),
      is_active: z.boolean().optional(),
      new_password: z.string().max(200).optional(),
      unlock: z.boolean().optional(),
    }).parse(req.body);
    if (b.new_password !== undefined) {
      const policy = validatePasswordPolicy(b.new_password);
      if (policy) throw new HttpError(400, policy);
    }
    const pwdHash = b.new_password !== undefined ? await hashPassword(b.new_password) : null;

    const updated = await withTx(db, async (tx) => {
      // Verrou sur les admins : empêche de supprimer le dernier administrateur actif
      const admins = await tx.query(`SELECT id FROM app_user WHERE role='admin' AND is_active FOR UPDATE`);
      const cur = (await tx.query('SELECT * FROM app_user WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw new HttpError(404, 'Utilisateur introuvable.');
      const losesAdmin = cur.role === 'admin' && cur.is_active && ((b.role && b.role !== 'admin') || b.is_active === false);
      if (losesAdmin && admins.rowCount! <= 1) throw new HttpError(400, 'Impossible : il doit rester au moins un administrateur actif.');
      const { rows } = await tx.query(
        `UPDATE app_user SET
           full_name = COALESCE($2, full_name),
           role = COALESCE($3, role),
           is_active = COALESCE($4, is_active),
           password_hash = COALESCE($5, password_hash),
           must_change_pwd = CASE WHEN $5::text IS NOT NULL THEN true ELSE must_change_pwd END,
           locked_until = CASE WHEN $6 THEN NULL ELSE locked_until END,
           failed_logins = CASE WHEN $6 THEN 0 ELSE failed_logins END,
           updated_at = now()
         WHERE id = $1 RETURNING ${USER_COLS}`,
        [id, b.full_name ?? null, b.role ?? null, b.is_active ?? null, pwdHash, b.unlock === true],
      );
      return rows[0];
    });
    if (b.is_active === false || pwdHash || b.role) await revokeAllSessions(db, id);
    await audit(db, {
      userId: req.user!.id, action: 'user.update', entity: 'user', entityId: id,
      details: { ...b, new_password: b.new_password !== undefined ? 'réinitialisé' : undefined }, ip: req.ip,
    });
    return updated;
  });

  // ---- Matrice des permissions ----
  app.get('/permissions', guard, async () => {
    const { rows } = await db.query('SELECT role, permission FROM role_permission');
    return {
      roles: ROLES.map((r) => ({ code: r, label: ROLE_LABELS[r] })),
      permissions: Object.entries(PERMISSIONS).map(([code, label]) => ({ code, label })),
      grants: rows,
    };
  });

  app.put('/permissions', guard, async (req) => {
    const b = z.object({
      grants: z.array(z.object({ role: z.enum(ROLES), permission: z.enum(Object.keys(PERMISSIONS) as [string, ...string[]]) })).max(500),
    }).parse(req.body);
    const grants = b.grants.filter((g) => g.role !== 'admin');
    await withTx(db, async (tx) => {
      // L'administrateur conserve toujours tous les droits
      await tx.query(`DELETE FROM role_permission WHERE role <> 'admin'`);
      for (const g of grants) await tx.query('INSERT INTO role_permission(role, permission) VALUES ($1,$2) ON CONFLICT DO NOTHING', [g.role, g.permission]);
      await audit(tx, { userId: req.user!.id, action: 'permissions.update', details: { nb_droits: grants.length }, ip: req.ip });
    });
    return { ok: true };
  });
};
export default routes;
