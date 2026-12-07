import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { storeFile, readStoredFile, UploadError } from '../files.js';
import { withTx } from '../db.js';
import { recomputeAll } from '../prices.js';
import { isValidIban, isValidSiret, isValidFrVat, formatIban } from '../validators.js';

const pct = z.coerce.number().min(0).max(99.999);
const txt = (max = 300) => z.string().trim().max(max);

export const settingsSchema = z.object({
  legal_name: txt(200).min(1, 'Raison sociale obligatoire'),
  legal_form: txt(50),
  share_capital: txt(50),
  siret: txt(20).refine((v) => v === '' || isValidSiret(v), 'SIRET invalide (clé de contrôle)'),
  ape_code: txt(10),
  rcs: txt(100),
  vat_number: txt(20).refine((v) => v === '' || isValidFrVat(v) || !v.toUpperCase().startsWith('FR'), 'N° de TVA intracommunautaire invalide'),
  address_line1: txt(), address_line2: txt(), postal_code: txt(10), city: txt(100), country: txt(60),
  phone: txt(30), email: z.union([z.literal(''), z.string().trim().email('E-mail invalide').max(200)]), website: txt(200),
  manager_name: txt(150),
  bank_name: txt(100),
  iban: txt(40).refine((v) => v === '' || isValidIban(v), 'IBAN invalide (clé de contrôle)'),
  bic: txt(11).refine((v) => v === '' || /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/i.test(v), 'BIC invalide'),
  insurer_name: txt(150), insurance_policy: txt(100), insurance_coverage: txt(500),
  default_vat_rate: z.coerce.number().min(0).max(99.99),
  quote_validity_days: z.coerce.number().int().min(1).max(365),
  payment_terms: txt(2000), late_penalty_text: txt(2000), general_conditions: txt(20000),
  quote_footer: txt(1000), invoice_footer: txt(1000),
  default_hourly_rate: z.coerce.number().min(0).max(1000),
  default_site_costs_pct: pct, default_overhead_pct: pct, default_margin_pct: pct, min_margin_alert_pct: pct,
  // Lots 3 à 7
  quote_intro_particulier: z.string().trim().max(3000).optional(), quote_intro_professionnel: z.string().trim().max(3000).optional(), quote_intro_marche_public: z.string().trim().max(3000).optional(),
  default_deposit_pct: z.coerce.number().min(0).max(100).optional(),
  default_retention_pct: z.coerce.number().min(0).max(5).optional(),
  vat_on_debits: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional(),
  overtime_multiplier: z.coerce.number().min(1).max(3).optional(),
  price_increase_alert_pct: z.coerce.number().min(0).max(100).optional(),
  price_validity_days: z.coerce.number().int().min(1).max(730).optional(),
  acc_customers: z.string().trim().max(20).optional(), acc_suppliers: z.string().trim().max(20).optional(), acc_sales: z.string().trim().max(20).optional(), acc_vat_collected: z.string().trim().max(20).optional(), acc_vat_deductible: z.string().trim().max(20).optional(),
  acc_purchases: z.string().trim().max(20).optional(), acc_subcontracting: z.string().trim().max(20).optional(), acc_other_purchases: z.string().trim().max(20).optional(), acc_bank: z.string().trim().max(20).optional(), acc_retention: z.string().trim().max(20).optional(),

});

const FIELDS = Object.keys(settingsSchema.shape) as (keyof typeof settingsSchema.shape)[];

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;

  app.get('/', { preHandler: app.requirePerm('settings.read') }, async () => {
    const { rows } = await db.query('SELECT * FROM company_settings WHERE id = 1');
    return rows[0];
  });

  app.put('/', { preHandler: app.requirePerm('settings.write') }, async (req) => {
    const data = settingsSchema.parse(req.body);
    data.iban = data.iban ? formatIban(data.iban) : '';
    data.bic = data.bic.toUpperCase();
    data.siret = data.siret.replace(/\s/g, '');
    data.vat_number = data.vat_number.replace(/\s/g, '').toUpperCase();
    const vatOk = await db.query('SELECT 1 FROM vat_rate WHERE rate = $1 AND is_active', [data.default_vat_rate]);
    if (!vatOk.rowCount) throw Object.assign(new Error('Le taux de TVA par défaut doit exister dans la liste des taux actifs.'), { statusCode: 400 });

    const PRICING = ['default_hourly_rate', 'default_site_costs_pct', 'default_overhead_pct', 'default_margin_pct', 'min_margin_alert_pct'];
    const { row, changed, repriced } = await withTx(db, async (tx) => {
      const before = (await tx.query('SELECT * FROM company_settings WHERE id=1 FOR UPDATE')).rows[0];
      // Champs absents de la requête : valeur actuelle conservée
      const present = FIELDS.filter((f) => data[f] !== undefined);
      const sets = present.map((f, i) => `${f} = $${i + 1}`).join(', ');
      const { rows } = await tx.query(
        `UPDATE company_settings SET ${sets}, updated_at = now(), updated_by = $${present.length + 1} WHERE id = 1 RETURNING *`,
        [...present.map((f) => data[f]), req.user!.id],
      );
      const changed = FIELDS.filter((f) => String(before[f]) !== String(rows[0][f]));
      // Paramètres de chiffrage modifiés → la bibliothèque est recalculée (les devis existants ne bougent pas)
      const repriced = changed.some((f) => PRICING.includes(f)) ? await recomputeAll(tx, req.user!.id) : 0;
      await audit(tx, { userId: req.user!.id, action: 'settings.update', entity: 'company_settings', entityId: '1', details: { champs_modifies: changed, ouvrages_recalcules: repriced }, ip: req.ip });
      return { row: rows[0], changed, repriced };
    });
    void changed;
    return { ...row, ouvrages_recalcules: repriced };
  });

  app.post('/logo', { preHandler: app.requirePerm('settings.write') }, async (req) => {
    const file = await req.file();
    if (!file) throw new UploadError('Aucun fichier reçu.');
    const buffer = await file.toBuffer();
    if (file.file.truncated) throw new UploadError('Fichier trop volumineux.');
    const stored = await storeFile(db, cfg.STORAGE_DIR, {
      buffer, originalName: file.filename, category: 'logo', userId: req.user!.id, maxBytes: 5 * 1024 * 1024,
    });
    await db.query('UPDATE company_settings SET logo_file_id = $1, updated_at = now(), updated_by = $2 WHERE id = 1', [stored.id, req.user!.id]);
    await audit(db, { userId: req.user!.id, action: 'settings.logo_update', entity: 'stored_file', entityId: stored.id, ip: req.ip });
    return { logo_file_id: stored.id };
  });

  app.delete('/logo', { preHandler: app.requirePerm('settings.write') }, async (req) => {
    await db.query('UPDATE company_settings SET logo_file_id = NULL, updated_at = now(), updated_by = $1 WHERE id = 1', [req.user!.id]);
    await audit(db, { userId: req.user!.id, action: 'settings.logo_remove', ip: req.ip });
    return { ok: true };
  });

  // Logo visible par tout utilisateur connecté (affiché dans l'interface)
  app.get('/logo', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Connexion requise.' });
    const { rows } = await db.query('SELECT logo_file_id FROM company_settings WHERE id=1');
    if (!rows[0]?.logo_file_id) return reply.code(404).send({ error: 'Aucun logo.' });
    const f = await readStoredFile(db, cfg.STORAGE_DIR, rows[0].logo_file_id);
    if (!f) return reply.code(404).send({ error: 'Aucun logo.' });
    reply.header('Cache-Control', 'private, max-age=300');
    return reply.type(f.meta.mime_type).send(f.buffer);
  });
};
export default routes;
