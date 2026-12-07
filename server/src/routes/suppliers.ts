import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../app.js';
import { audit } from '../audit.js';

/** Fournisseurs : version minimale (Lot 2), complétée au Lot 5 (commandes, factures). */
const routes: FastifyPluginAsync = async (app) => {
  app.get('/', { preHandler: app.requirePerm('prices.read') }, async () =>
    (await app.db.query('SELECT id, name, email, phone FROM supplier WHERE NOT is_archived ORDER BY lower(name)')).rows);

  app.post('/', { preHandler: app.requirePerm('prices.write') }, async (req) => {
    const b = z.object({ name: z.string().trim().min(1, 'Nom obligatoire').max(150), email: z.union([z.literal(''), z.string().email()]).default(''), phone: z.string().trim().max(30).default('') }).parse(req.body);
    const r = await app.db.query('INSERT INTO supplier(name, email, phone) VALUES ($1,$2,$3) ON CONFLICT (lower(name)) DO NOTHING RETURNING *', [b.name, b.email, b.phone]);
    if (!r.rows[0]) throw new HttpError(409, 'Ce fournisseur existe déjà.');
    await audit(app.db, { userId: req.user!.id, action: 'supplier.create', entity: 'supplier', entityId: r.rows[0].id, details: { name: b.name }, ip: req.ip });
    return r.rows[0];
  });
};
export default routes;
