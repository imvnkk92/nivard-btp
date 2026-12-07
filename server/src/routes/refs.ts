import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';

/** Référentiels : taux de TVA, unités, corps d'état, numérotation. */
const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;

  app.get('/', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Connexion requise.' });
    const [vat, units, trades, seq] = await Promise.all([
      db.query('SELECT id, rate, label, legal_note, is_active FROM vat_rate ORDER BY rate DESC'),
      db.query('SELECT code, label, decimals, is_active FROM unit ORDER BY label'),
      db.query('SELECT code, label, sort FROM trade ORDER BY sort'),
      db.query(`SELECT c.doc_type, c.prefix, c.padding, c.label,
                       (SELECT last_number FROM document_sequence s WHERE s.doc_type=c.doc_type AND s.year=extract(year FROM now())::int) AS last_number
                  FROM document_sequence_config c ORDER BY c.label`),
    ]);
    return { vatRates: vat.rows, units: units.rows, trades: trades.rows, sequences: seq.rows };
  });

  app.post('/vat-rates', { preHandler: app.requirePerm('settings.write') }, async (req) => {
    const b = z.object({ rate: z.coerce.number().min(0).max(99.99), label: z.string().trim().min(2).max(120), legal_note: z.string().trim().max(500).default('') }).parse(req.body);
    const dup = await db.query('SELECT 1 FROM vat_rate WHERE rate=$1', [b.rate]);
    if (dup.rowCount) throw new HttpError(409, 'Ce taux existe déjà.');
    const { rows } = await db.query('INSERT INTO vat_rate(rate,label,legal_note) VALUES ($1,$2,$3) RETURNING *', [b.rate, b.label, b.legal_note]);
    await audit(db, { userId: req.user!.id, action: 'vat_rate.create', entity: 'vat_rate', entityId: String(rows[0].id), details: b, ip: req.ip });
    return rows[0];
  });

  // Un taux n'est jamais supprimé (documents historiques) : on le désactive.
  app.patch('/vat-rates/:id', { preHandler: app.requirePerm('settings.write') }, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const b = z.object({ label: z.string().trim().min(2).max(120).optional(), legal_note: z.string().trim().max(500).optional(), is_active: z.boolean().optional() }).parse(req.body);
    if (b.is_active === false) {
      const def = await db.query('SELECT 1 FROM company_settings c JOIN vat_rate v ON v.rate = c.default_vat_rate WHERE v.id=$1', [id]);
      if (def.rowCount) throw new HttpError(400, 'Impossible de désactiver le taux de TVA par défaut.');
    }
    const { rows } = await db.query(
      'UPDATE vat_rate SET label=COALESCE($2,label), legal_note=COALESCE($3,legal_note), is_active=COALESCE($4,is_active) WHERE id=$1 RETURNING *',
      [id, b.label ?? null, b.legal_note ?? null, b.is_active ?? null],
    );
    if (!rows[0]) throw new HttpError(404, 'Taux introuvable.');
    await audit(db, { userId: req.user!.id, action: 'vat_rate.update', entity: 'vat_rate', entityId: String(id), details: b, ip: req.ip });
    return rows[0];
  });

  app.post('/units', { preHandler: app.requirePerm('settings.write') }, async (req) => {
    const b = z.object({ code: z.string().trim().min(1).max(10), label: z.string().trim().min(1).max(60), decimals: z.coerce.number().int().min(0).max(4) }).parse(req.body);
    const { rows } = await db.query('INSERT INTO unit(code,label,decimals) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING RETURNING *', [b.code, b.label, b.decimals]);
    if (!rows[0]) throw new HttpError(409, 'Cette unité existe déjà.');
    await audit(db, { userId: req.user!.id, action: 'unit.create', entity: 'unit', entityId: b.code, ip: req.ip });
    return rows[0];
  });

  // Modifier le préfixe s'applique aux prochains numéros uniquement.
  app.put('/sequences/:docType', { preHandler: app.requirePerm('settings.write') }, async (req) => {
    const { docType } = z.object({ docType: z.string().max(30) }).parse(req.params);
    const b = z.object({
      prefix: z.string().trim().min(1).max(8).regex(/^[A-Z0-9_-]+$/i, 'Préfixe : lettres, chiffres, - ou _'),
      padding: z.coerce.number().int().min(3).max(8),
    }).parse(req.body);
    const year = new Date().getFullYear();
    const issued = await db.query('SELECT last_number FROM document_sequence WHERE doc_type=$1 AND year=$2', [docType, year]);
    if (issued.rows[0]?.last_number > 0) {
      throw new HttpError(400, 'Des numéros ont déjà été attribués cette année : le format ne peut changer qu\'au 1er janvier pour garder une séquence cohérente.');
    }
    const { rows } = await db.query('UPDATE document_sequence_config SET prefix=$2, padding=$3 WHERE doc_type=$1 RETURNING *', [docType, b.prefix.toUpperCase(), b.padding]);
    if (!rows[0]) throw new HttpError(404, 'Type de document inconnu.');
    await db.query('UPDATE document_sequence SET prefix=$2, padding=$3 WHERE doc_type=$1 AND year=$4', [docType, b.prefix.toUpperCase(), b.padding, year]);
    await audit(db, { userId: req.user!.id, action: 'sequence.update', entity: 'sequence', entityId: docType, details: b, ip: req.ip });
    return rows[0];
  });
};
export default routes;
