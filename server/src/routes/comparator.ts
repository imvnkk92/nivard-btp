import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { numField, loadItemInput, saveItem } from '../prices.js';
import { nextDocumentNumber } from '../sequences.js';
import { compare, verification, type Offer } from '../comparator.js';
import { readTabular } from '../excel.js';
import { readUpload } from './prices.js';
import { recordPrice } from './purchases.js';

const uuid = z.string().uuid();
const STATUS_ALIAS: Record<string, string> = { catalogue: 'catalogue', public: 'catalogue', pro: 'pro', professionnel: 'pro', negocie: 'negocie', negocié: 'negocie', estime: 'estime', estimé: 'estime', non_verifie: 'non_verifie', '': 'non_verifie' };
const key = (s = '') => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('purchases.read') };
  const write = { preHandler: app.requirePerm('purchases.write') };
  const validity = async () => Number((await db.query('SELECT price_validity_days FROM company_settings WHERE id=1')).rows[0].price_validity_days);

  /** Recherche : désignation, marque, référence fabricant/fournisseur, EAN, clé d'équivalence, caractéristiques. Dernier prix connu par offre. */
  app.get('/search', read, async (req) => {
    const { q } = z.object({ q: z.string().trim().min(2).max(100) }).parse(req.query);
    const days = await validity();
    const rows = (await db.query(`SELECT DISTINCT ON (p.supplier_id, lower(p.supplier_ref), p.spec_key, p.designation) p.*, s.name AS supplier_name
      FROM supplier_price p JOIN supplier s ON s.id=p.supplier_id
      WHERE p.designation ILIKE '%'||$1||'%' OR p.brand ILIKE '%'||$1||'%' OR p.manufacturer_ref ILIKE $1 OR p.supplier_ref ILIKE $1 OR p.ean = $1 OR p.spec_key ILIKE '%'||$1||'%' OR p.characteristics ILIKE '%'||$1||'%'
      ORDER BY p.supplier_id, lower(p.supplier_ref), p.spec_key, p.designation, p.price_date DESC, p.checked_at DESC LIMIT 300`, [q])).rows;
    return rows.map((r) => ({ ...r, verification: verification(r, days) }));
  });

  /** Comparaison pour un besoin chantier : quantité, pertes, conditionnement, livraison, remise, écart au prévu. */
  app.post('/compare', read, async (req) => {
    const b = z.object({ spec_key: z.string().trim().min(1, 'Clé d\'équivalence obligatoire').max(200), quantity: numField({ min: 0.0001 }).refine((v) => v !== null, 'Quantité obligatoire'),
      waste_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'), planned_unit_cost: numField({ min: 0 }) }).parse(req.body);
    const offers = (await db.query(`SELECT DISTINCT ON (p.supplier_id, lower(p.supplier_ref)) p.*, s.name AS supplier_name FROM supplier_price p JOIN supplier s ON s.id=p.supplier_id
      WHERE p.spec_key=$1 ORDER BY p.supplier_id, lower(p.supplier_ref), p.price_date DESC, p.checked_at DESC`, [b.spec_key])).rows as Offer[];
    if (!offers.length) throw new HttpError(404, 'Aucune offre pour cette clé d\'équivalence.');
    return compare(offers, { quantity: b.quantity!, waste_pct: b.waste_pct, planned_unit_cost: b.planned_unit_cost }, await validity());
  });

  /** Saisie manuelle d'une offre / d'un prix relevé. */
  app.post('/offers', write, async (req) => {
    const b = z.object({
      supplier_id: uuid, supplier_ref: z.string().trim().max(100).default(''), designation: z.string().trim().min(2).max(500), brand: z.string().trim().max(100).default(''),
      manufacturer_ref: z.string().trim().max(100).default(''), ean: z.string().trim().regex(/^(\d{8}|\d{12,14})?$/, 'EAN invalide').default(''), spec_key: z.string().trim().max(200).default(''),
      characteristics: z.string().trim().max(1000).default(''), unit_code: z.string().max(10).nullable().optional().transform((v) => v || null),
      pack_qty: numField({ min: 0.0001 }).transform((v) => v ?? '1'), pack_label: z.string().trim().max(100).default(''), unit_price: numField({ min: 0 }).refine((v) => v !== null, 'Prix obligatoire'),
      price_status: z.enum(['catalogue', 'pro', 'negocie', 'estime', 'non_verifie']), price_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), valid_until: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional().transform((v) => v || null),
      delivery_fee: numField({ min: 0 }), free_delivery_from: numField({ min: 0 }), lead_time_days: z.coerce.number().int().min(0).max(365).nullable().optional(),
      availability: z.string().max(100).default(''), agency: z.string().max(150).default(''), url: z.union([z.literal(''), z.string().url()]).default(''), discount_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0'),
    }).parse(req.body);
    return withTx(db, async (tx) => {
      const alert = await recordPrice(tx, { supplier_id: b.supplier_id, supplier_ref: b.supplier_ref, designation: b.designation, unit_code: b.unit_code, unit_price: b.unit_price!, source: 'manuel', userId: req.user!.id, price_status: b.price_status });
      const id = (await tx.query('SELECT id FROM supplier_price WHERE supplier_id=$1 AND created_by=$2 ORDER BY checked_at DESC LIMIT 1', [b.supplier_id, req.user!.id])).rows[0].id;
      await tx.query(`UPDATE supplier_price SET brand=$2, manufacturer_ref=$3, ean=$4, spec_key=$5, characteristics=$6, pack_qty=$7, pack_label=$8, price_date=$9, valid_until=$10, delivery_fee=$11, free_delivery_from=$12,
        lead_time_days=$13, availability=$14, agency=$15, url=$16, discount_pct=$17 WHERE id=$1`,
        [id, b.brand, b.manufacturer_ref, b.ean, b.spec_key, b.characteristics, b.pack_qty, b.pack_label, b.price_date, b.valid_until, b.delivery_fee, b.free_delivery_from, b.lead_time_days ?? null, b.availability, b.agency, b.url, b.discount_pct]);
      return { id, price_alert: alert };
    });
  });

  /** Import d'un catalogue / fichier tarif (fourni par le fournisseur ou exporté de l'espace pro). Historique conservé, hausses signalées. */
  app.post('/import', write, async (req) => {
    const { dryRun } = z.object({ dryRun: z.enum(['0', '1']).default('1') }).parse(req.query);
    const { buffer, filename } = await readUpload(req, cfg.MAX_UPLOAD_MB);
    const sheets = await readTabular(buffer, filename);
    const rows = Object.values(sheets)[0] ?? [];
    if (!rows.length) throw new HttpError(400, 'Fichier vide.');
    const errors: { row: string; message: string }[] = [];
    const alerts: unknown[] = [];
    let created = 0;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      for (const r of rows) {
        const g = (...k: string[]) => k.map((x) => r[x]).find((v) => v !== undefined && v !== '') ?? '';
        await client.query('SAVEPOINT l');
        try {
          const supplierName = g('fournisseur', 'supplier');
          if (!supplierName) throw new Error('fournisseur manquant');
          const sup = (await client.query(`INSERT INTO supplier(name) VALUES ($1) ON CONFLICT (lower(name)) DO UPDATE SET name=supplier.name RETURNING id`, [supplierName])).rows[0].id;
          const price = Number(g('prix_ht', 'prix', 'prix_unitaire_ht').replace(',', '.'));
          if (!Number.isFinite(price) || price < 0) throw new Error('prix HT invalide');
          const status = STATUS_ALIAS[key(g('statut_prix', 'statut'))];
          if (!status) throw new Error(`statut de prix « ${g('statut_prix')} » inconnu (catalogue, pro, negocie, estime, non_verifie)`);
          const date = g('date_prix', 'date') || new Date().toISOString().slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date au format AAAA-MM-JJ attendue');
          const unit = g('unite', 'unit') || null;
          if (unit && !(await client.query('SELECT 1 FROM unit WHERE code=$1', [unit])).rowCount) throw new Error(`unité « ${unit} » inconnue`);
          const a = await recordPrice(client, { supplier_id: sup, supplier_ref: g('ref', 'reference', 'ref_fournisseur'), designation: g('designation', 'libelle'), unit_code: unit, unit_price: String(price), source: 'import', userId: req.user!.id, price_status: status });
          if (a) alerts.push(a);
          const id = (await client.query('SELECT id FROM supplier_price WHERE supplier_id=$1 ORDER BY checked_at DESC, id DESC LIMIT 1', [sup])).rows[0].id;
          const num = (k: string[]) => { const v = g(...k).replace(',', '.'); return v === '' ? null : Number(v); };
          await client.query(`UPDATE supplier_price SET brand=$2, manufacturer_ref=$3, ean=$4, spec_key=$5, characteristics=$6, pack_qty=$7, pack_label=$8, price_date=$9, valid_until=$10,
            delivery_fee=$11, free_delivery_from=$12, lead_time_days=$13, availability=$14, agency=$15, url=$16 WHERE id=$1`,
            [id, g('marque', 'brand'), g('ref_fabricant', 'reference_fabricant'), g('ean', 'code_ean'), g('cle_equivalence', 'cle', 'spec_key'), g('caracteristiques'), num(['quantite_par_conditionnement', 'qte_conditionnement']) ?? 1,
              g('conditionnement'), date, g('validite', 'valid_until') || null, num(['frais_livraison']), num(['franco', 'franco_de_port']), num(['delai', 'delai_jours']), g('disponibilite'), g('agence'), g('url', 'lien')]);
          created++;
          await client.query('RELEASE SAVEPOINT l');
        } catch (e) { await client.query('ROLLBACK TO SAVEPOINT l'); errors.push({ row: r.__row, message: (e as Error).message }); }
      }
      const commit = dryRun === '0' && !errors.length;
      if (commit) await audit(client, { userId: req.user!.id, action: 'comparator.import', details: { fichier: filename, lignes: created }, ip: req.ip });
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return { dryRun: dryRun === '1', committed: commit, created, errors, errorCount: errors.length, price_alerts: alerts };
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
  });

  /** Mise à jour d'un prix de référence de la bibliothèque à partir d'une offre : action explicite, ancien prix historisé. */
  app.post('/apply-to-library', { preHandler: app.requirePerm('prices.write', 'prices.cost.read') }, async (req) => {
    const b = z.object({ offer_id: uuid, item_id: uuid, component_index: z.coerce.number().int().min(0) }).parse(req.body);
    return withTx(db, async (tx) => {
      const o = (await tx.query('SELECT * FROM supplier_price WHERE id=$1', [b.offer_id])).rows[0];
      if (!o) throw new HttpError(404, 'Offre introuvable.');
      const input = await loadItemInput(tx, b.item_id);
      if (!input) throw new HttpError(404, 'Ouvrage introuvable.');
      const comp = input.components[b.component_index];
      if (!comp || comp.kind !== 'materiau') throw new HttpError(400, 'Composant matériau introuvable.');
      const before = comp.unit_cost;
      const unitPrice = (Number(o.unit_price) / Number(o.pack_qty) * (1 - Number(o.discount_pct) / 100)).toFixed(4);
      comp.unit_cost = unitPrice; comp.supplier_id = o.supplier_id; comp.supplier_ref = o.supplier_ref;
      input.source = `Offre ${o.supplier_ref || o.designation} du ${o.price_date}`; input.price_date = o.price_date; input.reliability = o.price_status === 'estime' || o.price_status === 'non_verifie' ? 'estimation' : 'verifie';
      const r = await saveItem(tx, input, req.user!.id, { id: b.item_id, reason: 'modification' });
      await audit(tx, { userId: req.user!.id, action: 'price.apply_offer', entity: 'price_item', entityId: b.item_id, details: { avant: before, apres: unitPrice, offre: b.offer_id }, ip: req.ip });
      return { result: r.result, previous_unit_cost: before, new_unit_cost: unitPrice };
    });
  });

  /** Préparation d'une commande à partir de l'offre choisie : BROUILLON uniquement (envoi = validation humaine). */
  app.post('/to-order', write, async (req) => {
    const b = z.object({ offer_id: uuid, packs: numField({ min: 1 }).refine((v) => v !== null, 'Nombre de conditionnements obligatoire'), site_id: uuid.nullable().optional() }).parse(req.body);
    return withTx(db, async (tx) => {
      const o = (await tx.query('SELECT * FROM supplier_price WHERE id=$1', [b.offer_id])).rows[0];
      if (!o) throw new HttpError(404, 'Offre introuvable.');
      const number = await nextDocumentNumber(tx, 'commande');
      const po = (await tx.query(`INSERT INTO purchase_order(number, supplier_id, site_id, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [number, o.supplier_id, b.site_id ?? null, `Préparée depuis le comparateur (prix du ${o.price_date}, à reconfirmer avant envoi).`, req.user!.id])).rows[0];
      const amount = (Number(b.packs) * Number(o.unit_price) * (1 - Number(o.discount_pct) / 100)).toFixed(2);
      await tx.query(`INSERT INTO purchase_order_line(po_id, sort, designation, supplier_ref, unit_code, quantity, unit_price, vat_rate, amount_ht) VALUES ($1,0,$2,$3,NULL,$4,$5,$6,$7)`,
        [po.id, `${o.designation}${o.pack_label ? ` (${o.pack_label})` : ''}`, o.supplier_ref, b.packs, (Number(o.unit_price) * (1 - Number(o.discount_pct) / 100)).toFixed(4), o.vat_rate, amount]);
      await tx.query('UPDATE purchase_order SET total_ht=$2::numeric, total_vat=round($2::numeric * $3::numeric / 100, 2), total_ttc=$2::numeric + round($2::numeric * $3::numeric / 100, 2) WHERE id=$1', [po.id, amount, o.vat_rate]);
      return { po_id: po.id, number, status: 'brouillon' };
    });
  });
};
export default routes;
