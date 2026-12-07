import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

const routes: FastifyPluginAsync = async (app) => {
  app.get('/', { preHandler: app.requirePerm('audit.read') }, async (req) => {
    const q = z.object({
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(50),
      action: z.string().max(60).optional(),
      userId: z.string().uuid().optional(),
    }).parse(req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.action) { params.push(q.action + '%'); where.push(`a.action LIKE $${params.length}`); }
    if (q.userId) { params.push(q.userId); where.push(`a.user_id = $${params.length}`); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = (await app.db.query(`SELECT count(*) AS n FROM audit_log a ${w}`, params)).rows[0].n;
    params.push(q.pageSize, (q.page - 1) * q.pageSize);
    const { rows } = await app.db.query(
      `SELECT a.id, a.at, a.action, a.entity, a.entity_id, a.details, a.ip, u.full_name AS user_name
         FROM audit_log a LEFT JOIN app_user u ON u.id = a.user_id ${w}
        ORDER BY a.at DESC, a.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { total, page: q.page, pageSize: q.pageSize, rows };
  });
};
export default routes;
