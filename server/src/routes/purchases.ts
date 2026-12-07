import type { FastifyPluginAsync } from 'fastify';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { withTx, type Tx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { numField } from '../prices.js';
import { nextDocumentNumber } from '../sequences.js';
import { storeFile, readStoredFile } from '../files.js';
import { loadCompany } from '../pdf/base.js';
import { renderPurchaseOrderPdf } from '../pdf/invoice.js';
import { readUpload } from './prices.js';
import { isValidSiret } from '../validators.js';

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide');
const optDay = z.union([day, z.literal(''), z.null()]).optional().transform((v) => v || null);
const CATS = ['materiau', 'materiel', 'transport', 'evacuation', 'sous_traitance', 'frais'] as const;
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const supplierSchema = z.object({
  name: z.string().trim().min(1, 'Nom obligatoire').max(150), email: z.union([z.literal(''), z.string().trim().email('E-mail invalide')]).default(''),
  phone: z.string().trim().max(30).default(''), contact_name: z.string().trim().max(150).default(''),
  siret: z.string().trim().max(20).default('').transform((v) => v.replace(/\s/g, '')).refine((v) => v === '' || isValidSiret(v), 'SIRET invalide'),
  address_line1: z.string().trim().max(300).default(''), postal_code: z.string().trim().max(10).default(''), city: z.string().trim().max(100).default(''),
  website: z.string().trim().max(200).default(''), payment_days: z.coerce.number().int().min(0).max(120).default(30), trades: z.string().trim().max(300).default(''),
  notes: z.string().max(5000).default(''), account_code: z.string().trim().max(20).default(''),
});
const SUP_COLS = Object.keys(supplierSchema.shape) as (keyof z.infer<typeof supplierSchema>)[];

const poLineSchema = z.object({
  designation: z.string().trim().min(1, 'Désignation obligatoire').max(500), supplier_ref: z.string().trim().max(100).default(''),
  unit_code: z.string().max(10).nullable().optional().transform((v) => v || null),
  quantity: numField({ min: 0.0001 }).refine((v) => v !== null, 'Quantité obligatoire'), unit_price: numField({ min: 0 }).refine((v) => v !== null, 'Prix obligatoire'),
  vat_rate: numField({ min: 0, max: 99.99 }).transform((v) => v ?? '20'), price_item_id: uuid.nullable().optional().transform((v) => v ?? null),
  planned_unit_cost: numField({ min: 0 }),
});
const poSchema = z.object({
  supplier_id: uuid, site_id: uuid.nullable().optional().transform((v) => v ?? null), category: z.enum(CATS).default('materiau'),
  order_date: day, expected_date: optDay, delivery_address: z.string().trim().max(500).default(''), notes: z.string().max(5000).default(''),
  lines: z.array(poLineSchema).min(1, 'Au moins une ligne').max(500),
});

/** Prix prévu au chiffrage pour une référence fournisseur (composant de bibliothèque). */
async function plannedCost(tx: Tx, supplierRef: string): Promise<string | null> {
  if (!supplierRef) return null;
  return (await tx.query(`SELECT unit_cost FROM price_component WHERE lower(supplier_ref)=lower($1) AND unit_cost IS NOT NULL LIMIT 1`, [supplierRef])).rows[0]?.unit_cost ?? null;
}

async function savePoLines(tx: Tx, poId: string, lines: z.infer<typeof poLineSchema>[]) {
  await tx.query('DELETE FROM purchase_order_line WHERE po_id=$1', [poId]);
  let ht = new Decimal(0), vat = new Decimal(0);
  for (const [i, l] of lines.entries()) {
    const amount = r2(new Decimal(l.quantity!).mul(l.unit_price!));
    ht = ht.plus(amount); vat = vat.plus(r2(amount.mul(l.vat_rate).div(100)));
    const planned = l.planned_unit_cost ?? await plannedCost(tx, l.supplier_ref);
    await tx.query(`INSERT INTO purchase_order_line(po_id, sort, designation, supplier_ref, unit_code, quantity, unit_price, vat_rate, amount_ht, planned_unit_cost, price_item_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [poId, i, l.designation, l.supplier_ref, l.unit_code, l.quantity, l.unit_price, l.vat_rate, amount.toFixed(2), planned, l.price_item_id]);
  }
  await tx.query('UPDATE purchase_order SET total_ht=$2, total_vat=$3, total_ttc=$4 WHERE id=$1', [poId, ht.toFixed(2), vat.toFixed(2), ht.plus(vat).toFixed(2)]);
}

/** Enregistre un prix fournisseur et renvoie une alerte si hausse au-delà du seuil. */
export async function recordPrice(tx: Tx, p: { supplier_id: string; supplier_ref: string; designation: string; unit_code: string | null; unit_price: string; source: string; userId: string; price_status?: string }) {
  const last = p.supplier_ref ? (await tx.query(`SELECT unit_price, price_date FROM supplier_price WHERE supplier_id=$1 AND lower(supplier_ref)=lower($2) ORDER BY price_date DESC, checked_at DESC LIMIT 1`,
    [p.supplier_id, p.supplier_ref])).rows[0] : null;
  await tx.query(`INSERT INTO supplier_price(supplier_id, supplier_ref, designation, unit_code, unit_price, source, price_status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [p.supplier_id, p.supplier_ref, p.designation, p.unit_code, p.unit_price, p.source, p.price_status ?? 'negocie', p.userId]);
  if (!last || Number(last.unit_price) === 0) return null;
  const threshold = Number((await tx.query('SELECT price_increase_alert_pct FROM company_settings WHERE id=1')).rows[0].price_increase_alert_pct);
  const pct = (Number(p.unit_price) / Number(last.unit_price) - 1) * 100;
  return pct > threshold ? { supplier_ref: p.supplier_ref, designation: p.designation, previous: last.unit_price, current: p.unit_price, increase_pct: pct.toFixed(1) } : null;
}

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('purchases.read') };
  const write = { preHandler: app.requirePerm('purchases.write') };

  // ---------- Fournisseurs ----------
  app.get('/suppliers', read, async (req) => {
    const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    return (await db.query(`SELECT s.*, (SELECT COALESCE(sum(amount_ttc),0) FROM supplier_invoice i WHERE i.supplier_id=s.id AND i.status='a_payer') AS due
      FROM supplier s WHERE NOT is_archived AND ($1::text IS NULL OR s.name ILIKE '%'||$1||'%' OR s.trades ILIKE '%'||$1||'%') ORDER BY lower(name)`, [q ?? null])).rows;
  });
  app.get('/suppliers/:id', read, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const s = (await db.query('SELECT * FROM supplier WHERE id=$1', [id])).rows[0];
    if (!s) throw new HttpError(404, 'Fournisseur introuvable.');
    const [orders, invoices, prices] = await Promise.all([
      db.query('SELECT id, number, status, order_date, total_ht FROM purchase_order WHERE supplier_id=$1 ORDER BY order_date DESC LIMIT 100', [id]),
      db.query('SELECT id, supplier_ref, invoice_date, due_date, amount_ttc, status FROM supplier_invoice WHERE supplier_id=$1 ORDER BY invoice_date DESC LIMIT 100', [id]),
      db.query('SELECT * FROM supplier_price WHERE supplier_id=$1 ORDER BY price_date DESC, checked_at DESC LIMIT 300', [id]),
    ]);
    return { ...s, orders: orders.rows, invoices: invoices.rows, prices: prices.rows };
  });
  app.post('/suppliers', write, async (req) => {
    const b = supplierSchema.parse(req.body);
    const r = (await db.query(`INSERT INTO supplier(${SUP_COLS.join(',')}) VALUES (${SUP_COLS.map((_, i) => `$${i + 1}`).join(',')}) ON CONFLICT (lower(name)) DO NOTHING RETURNING *`, SUP_COLS.map((k) => b[k]))).rows[0];
    if (!r) throw new HttpError(409, 'Ce fournisseur existe déjà.');
    await audit(db, { userId: req.user!.id, action: 'supplier.create', entity: 'supplier', entityId: r.id, details: { name: b.name }, ip: req.ip });
    return r;
  });
  app.put('/suppliers/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = supplierSchema.parse(req.body);
    const r = (await db.query(`UPDATE supplier SET ${SUP_COLS.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [id, ...SUP_COLS.map((k) => b[k])])).rows[0];
    if (!r) throw new HttpError(404, 'Fournisseur introuvable.');
    return r;
  });

  // ---------- Demandes de prix et comparaison ----------
  const rfqLines = z.array(z.object({ designation: z.string().trim().min(1).max(500), unit_code: z.string().max(10).nullable().optional(), quantity: numField({ min: 0.0001 }).refine((v) => v !== null, 'Quantité obligatoire') })).min(1).max(300);
  app.get('/requests', read, async () => (await db.query(`SELECT r.*, s.code AS site_code, (SELECT count(*) FROM price_request_reply x WHERE x.request_id=r.id) AS replies FROM price_request r LEFT JOIN site s ON s.id=r.site_id ORDER BY r.created_at DESC`)).rows);
  app.post('/requests', write, async (req) => {
    const b = z.object({ title: z.string().trim().min(2).max(300), site_id: uuid.nullable().optional(), needed_by: optDay, lines: rfqLines }).parse(req.body);
    return (await db.query('INSERT INTO price_request(title, site_id, needed_by, lines, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.title, b.site_id ?? null, b.needed_by, JSON.stringify(b.lines), req.user!.id])).rows[0];
  });
  app.post('/requests/:id/replies', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ supplier_id: uuid, line_prices: z.array(numField({ min: 0 })).max(300), delivery_fee: numField({ min: 0 }).transform((v) => v ?? '0'),
      lead_time_days: z.coerce.number().int().min(0).max(365).nullable().optional(), valid_until: optDay, notes: z.string().max(2000).default('') }).parse(req.body);
    const r = (await db.query('SELECT * FROM price_request WHERE id=$1', [id])).rows[0];
    if (!r) throw new HttpError(404, 'Demande introuvable.');
    if (b.line_prices.length !== r.lines.length) throw new HttpError(400, 'Un prix (ou vide) est attendu pour chaque ligne.');
    return (await db.query(`INSERT INTO price_request_reply(request_id, supplier_id, line_prices, delivery_fee, lead_time_days, valid_until, notes) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (request_id, supplier_id) DO UPDATE SET line_prices=EXCLUDED.line_prices, delivery_fee=EXCLUDED.delivery_fee, lead_time_days=EXCLUDED.lead_time_days, valid_until=EXCLUDED.valid_until, notes=EXCLUDED.notes RETURNING *`,
      [id, b.supplier_id, JSON.stringify(b.line_prices), b.delivery_fee, b.lead_time_days ?? null, b.valid_until, b.notes])).rows[0];
  });
  /** Comparatif : total par fournisseur ; un fournisseur qui n'a pas chiffré toutes les lignes est signalé « incomplet » et n'est pas classé premier. */
  app.get('/requests/:id', read, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = (await db.query('SELECT * FROM price_request WHERE id=$1', [id])).rows[0];
    if (!r) throw new HttpError(404, 'Demande introuvable.');
    const replies = (await db.query(`SELECT x.*, s.name AS supplier_name FROM price_request_reply x JOIN supplier s ON s.id=x.supplier_id WHERE request_id=$1`, [id])).rows;
    const today = new Date().toISOString().slice(0, 10);
    const cmp = replies.map((x) => {
      let total = new Decimal(0); let complete = true;
      (r.lines as { quantity: string }[]).forEach((l, i) => {
        const p = x.line_prices[i];
        if (p === null || p === undefined || p === '') complete = false;
        else total = total.plus(r2(new Decimal(l.quantity).mul(p)));
      });
      const expired = !!x.valid_until && x.valid_until < today;
      return { ...x, total_ht: total.plus(x.delivery_fee).toFixed(2), complete, expired };
    }).sort((a, b) => Number(b.complete && !b.expired) - Number(a.complete && !a.expired) || Number(a.total_ht) - Number(b.total_ht));
    return { ...r, replies: cmp, best_reply_id: cmp.find((c) => c.complete && !c.expired)?.id ?? null };
  });
  /** Attribution : crée un bon de commande en BROUILLON (envoi = action humaine séparée). */
  app.post('/requests/:id/award', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { reply_id } = z.object({ reply_id: uuid }).parse(req.body);
    return withTx(db, async (tx) => {
      const r = (await tx.query('SELECT * FROM price_request WHERE id=$1 FOR UPDATE', [id])).rows[0];
      const x = (await tx.query('SELECT * FROM price_request_reply WHERE id=$1 AND request_id=$2', [reply_id, id])).rows[0];
      if (!r || !x) throw new HttpError(404, 'Réponse introuvable.');
      if (r.status !== 'ouverte') throw new HttpError(409, 'Demande déjà attribuée ou annulée.');
      const lines = (r.lines as { designation: string; unit_code: string | null; quantity: string }[]).map((l, i) => ({ ...l, price: x.line_prices[i] }));
      if (lines.some((l) => l.price === null || l.price === undefined)) throw new HttpError(400, 'Ce fournisseur n\'a pas chiffré toutes les lignes.');
      const number = await nextDocumentNumber(tx, 'commande');
      const po = (await tx.query(`INSERT INTO purchase_order(number, supplier_id, site_id, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [number, x.supplier_id, r.site_id, `Suite à la demande de prix « ${r.title} »`, req.user!.id])).rows[0];
      await savePoLines(tx, po.id, lines.map((l) => ({ designation: l.designation, supplier_ref: '', unit_code: l.unit_code ?? null, quantity: l.quantity, unit_price: String(l.price), vat_rate: '20', price_item_id: null, planned_unit_cost: null })));
      if (Number(x.delivery_fee) > 0) {
        const all = (await tx.query('SELECT * FROM purchase_order_line WHERE po_id=$1 ORDER BY sort', [po.id])).rows;
        await savePoLines(tx, po.id, [...all.map((l) => ({ designation: l.designation, supplier_ref: l.supplier_ref, unit_code: l.unit_code, quantity: l.quantity, unit_price: l.unit_price, vat_rate: l.vat_rate, price_item_id: null, planned_unit_cost: l.planned_unit_cost })),
          { designation: 'Frais de livraison', supplier_ref: '', unit_code: 'ft', quantity: '1', unit_price: x.delivery_fee, vat_rate: '20', price_item_id: null, planned_unit_cost: null }]);
      }
      await tx.query(`UPDATE price_request SET status='attribuee', awarded_reply_id=$2 WHERE id=$1`, [id, reply_id]);
      await audit(tx, { userId: req.user!.id, action: 'price_request.award', entity: 'price_request', entityId: id, details: { po: number }, ip: req.ip });
      return { po_id: po.id, number };
    });
  });

  // ---------- Bons de commande ----------
  app.get('/orders', read, async (req) => {
    const q = z.object({ site_id: uuid.optional(), supplier_id: uuid.optional(), status: z.string().max(20).optional() }).parse(req.query);
    return (await db.query(`SELECT po.*, s.name AS supplier_name, si.code AS site_code,
        (SELECT COALESCE(sum(amount_ht),0) FROM supplier_invoice x WHERE x.purchase_order_id=po.id AND x.status<>'annulee') AS invoiced_ht
      FROM purchase_order po JOIN supplier s ON s.id=po.supplier_id LEFT JOIN site si ON si.id=po.site_id
      WHERE ($1::uuid IS NULL OR po.site_id=$1) AND ($2::uuid IS NULL OR po.supplier_id=$2) AND ($3::text IS NULL OR po.status=$3)
      ORDER BY po.order_date DESC, po.number DESC LIMIT 500`, [q.site_id ?? null, q.supplier_id ?? null, q.status ?? null])).rows;
  });
  app.get('/orders/:id', read, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const po = (await db.query(`SELECT po.*, s.name AS supplier_name, si.code AS site_code, si.name AS site_name FROM purchase_order po JOIN supplier s ON s.id=po.supplier_id LEFT JOIN site si ON si.id=po.site_id WHERE po.id=$1`, [id])).rows[0];
    if (!po) throw new HttpError(404, 'Commande introuvable.');
    const lines = (await db.query(`SELECT l.*, COALESCE((SELECT sum(quantity) FROM delivery_line d WHERE d.po_line_id=l.id),0) AS received FROM purchase_order_line l WHERE po_id=$1 ORDER BY sort`, [id])).rows
      .map((l) => ({ ...l, remaining: Decimal.max(new Decimal(l.quantity).minus(l.received), 0).toString(),
        variance_pct: l.planned_unit_cost && Number(l.planned_unit_cost) > 0 ? ((Number(l.unit_price) / Number(l.planned_unit_cost) - 1) * 100).toFixed(1) : null }));
    const deliveries = (await db.query('SELECT * FROM delivery_note WHERE po_id=$1 ORDER BY received_on', [id])).rows;
    const invoices = (await db.query('SELECT id, supplier_ref, invoice_date, amount_ht, status FROM supplier_invoice WHERE purchase_order_id=$1', [id])).rows;
    return { ...po, lines, deliveries, invoices };
  });
  app.post('/orders', write, async (req) => {
    const b = poSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const number = await nextDocumentNumber(tx, 'commande');
      const po = (await tx.query(`INSERT INTO purchase_order(number, supplier_id, site_id, category, order_date, expected_date, delivery_address, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [number, b.supplier_id, b.site_id, b.category, b.order_date, b.expected_date, b.delivery_address, b.notes, req.user!.id])).rows[0];
      await savePoLines(tx, po.id, b.lines);
      return { id: po.id, number };
    });
  });
  app.put('/orders/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = poSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const po = (await tx.query('SELECT status FROM purchase_order WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!po) throw new HttpError(404, 'Commande introuvable.');
      if (po.status !== 'brouillon') throw new HttpError(409, 'Commande envoyée : modification impossible (annulez et recréez).');
      await tx.query(`UPDATE purchase_order SET supplier_id=$2, site_id=$3, category=$4, order_date=$5, expected_date=$6, delivery_address=$7, notes=$8 WHERE id=$1`,
        [id, b.supplier_id, b.site_id, b.category, b.order_date, b.expected_date, b.delivery_address, b.notes]);
      await savePoLines(tx, id, b.lines);
      return { ok: true };
    });
  });
  /** Envoi = engagement de l'entreprise : action explicite, tracée ; historise les prix et signale les hausses. */
  app.post('/orders/:id/send', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { confirm } = z.object({ confirm: z.literal(true, { message: 'Confirmation explicite requise avant d\'envoyer une commande.' }) }).parse(req.body ?? {});
    void confirm;
    return withTx(db, async (tx) => {
      const po = (await tx.query('SELECT * FROM purchase_order WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!po) throw new HttpError(404, 'Commande introuvable.');
      if (po.status !== 'brouillon') throw new HttpError(409, 'Commande déjà envoyée.');
      await tx.query(`UPDATE purchase_order SET status='envoyee', sent_at=now(), sent_by=$2 WHERE id=$1`, [id, req.user!.id]);
      const alerts = [];
      for (const l of (await tx.query('SELECT * FROM purchase_order_line WHERE po_id=$1', [id])).rows) {
        if (!l.supplier_ref && l.designation === 'Frais de livraison') continue;
        const a = await recordPrice(tx, { supplier_id: po.supplier_id, supplier_ref: l.supplier_ref, designation: l.designation, unit_code: l.unit_code, unit_price: l.unit_price, source: 'commande', userId: req.user!.id });
        if (a) alerts.push(a);
      }
      await audit(tx, { userId: req.user!.id, action: 'purchase_order.send', entity: 'purchase_order', entityId: id, details: { number: po.number, total_ht: po.total_ht }, ip: req.ip });
      return { ok: true, price_alerts: alerts };
    });
  });
  app.post('/orders/:id/cancel', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const po = (await db.query('SELECT status FROM purchase_order WHERE id=$1', [id])).rows[0];
    if (!po) throw new HttpError(404, 'Commande introuvable.');
    if ((await db.query('SELECT 1 FROM delivery_note WHERE po_id=$1', [id])).rowCount) throw new HttpError(409, 'Commande déjà (partiellement) livrée.');
    await db.query(`UPDATE purchase_order SET status='annulee' WHERE id=$1`, [id]);
    await audit(db, { userId: req.user!.id, action: 'purchase_order.cancel', entity: 'purchase_order', entityId: id, ip: req.ip });
    return { ok: true };
  });
  app.get('/orders/:id/pdf', read, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const po = (await db.query('SELECT * FROM purchase_order WHERE id=$1', [id])).rows[0];
    if (!po) throw new HttpError(404, 'Commande introuvable.');
    const lines = (await db.query('SELECT * FROM purchase_order_line WHERE po_id=$1 ORDER BY sort', [id])).rows;
    const supplier = (await db.query('SELECT * FROM supplier WHERE id=$1', [po.supplier_id])).rows[0];
    const site = po.site_id ? (await db.query('SELECT code, name FROM site WHERE id=$1', [po.site_id])).rows[0] : null;
    const { company, logo } = await loadCompany(db, cfg.STORAGE_DIR);
    return reply.type('application/pdf').header('Content-Disposition', `inline; filename="${po.number}.pdf"`).send(await renderPurchaseOrderPdf({ po, lines, supplier, site, company, logo }));
  });

  // ---------- Livraisons et reliquats ----------
  app.post('/orders/:id/deliveries', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ received_on: day, supplier_ref: z.string().trim().max(100).default(''), notes: z.string().max(2000).default(''),
      lines: z.array(z.object({ po_line_id: uuid, quantity: numField({ min: 0 }).transform((v) => v ?? '0') })).min(1) }).parse(req.body);
    return withTx(db, async (tx) => {
      const po = (await tx.query('SELECT * FROM purchase_order WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!po) throw new HttpError(404, 'Commande introuvable.');
      if (!['envoyee', 'partielle'].includes(po.status)) throw new HttpError(409, 'La commande doit être envoyée et non soldée.');
      const lines = b.lines.filter((l) => Number(l.quantity) > 0);
      if (!lines.length) throw new HttpError(400, 'Aucune quantité reçue.');
      const dn = (await tx.query('INSERT INTO delivery_note(po_id, received_on, supplier_ref, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [id, b.received_on, b.supplier_ref, b.notes, req.user!.id])).rows[0];
      for (const l of lines) {
        const pl = (await tx.query(`SELECT quantity, designation, COALESCE((SELECT sum(quantity) FROM delivery_line d WHERE d.po_line_id=l.id),0) AS received FROM purchase_order_line l WHERE id=$1 AND po_id=$2`, [l.po_line_id, id])).rows[0];
        if (!pl) throw new HttpError(400, 'Ligne de commande inconnue.');
        if (new Decimal(pl.received).plus(l.quantity).gt(pl.quantity)) throw new HttpError(400, `« ${pl.designation} » : quantité reçue supérieure au reliquat (${new Decimal(pl.quantity).minus(pl.received)}).`);
        await tx.query('INSERT INTO delivery_line(delivery_id, po_line_id, quantity) VALUES ($1,$2,$3)', [dn.id, l.po_line_id, l.quantity]);
      }
      const left = (await tx.query(`SELECT count(*) n FROM purchase_order_line l WHERE po_id=$1 AND quantity > COALESCE((SELECT sum(quantity) FROM delivery_line d WHERE d.po_line_id=l.id),0)`, [id])).rows[0].n;
      const status = Number(left) === 0 ? 'livree' : 'partielle';
      await tx.query('UPDATE purchase_order SET status=$2 WHERE id=$1', [id, status]);
      return { id: dn.id, status };
    });
  });
  app.post('/deliveries/:id/file', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { buffer, filename } = await readUpload(req, cfg.MAX_UPLOAD_MB);
    const f = await storeFile(db, cfg.STORAGE_DIR, { buffer, originalName: filename, category: 'piece_jointe', userId: req.user!.id, maxBytes: cfg.MAX_UPLOAD_MB * 1024 * 1024 });
    await db.query('UPDATE delivery_note SET file_id=$2 WHERE id=$1', [id, f.id]);
    return { ok: true };
  });

  // ---------- Factures d'achat ----------
  const sInvSchema = z.object({
    supplier_id: uuid, supplier_ref: z.string().trim().min(1, 'N° de facture fournisseur obligatoire').max(100), site_id: uuid.nullable().optional().transform((v) => v ?? null),
    purchase_order_id: uuid.nullable().optional().transform((v) => v ?? null), category: z.enum(CATS).default('materiau'), invoice_date: day, due_date: optDay,
    amount_ht: numField().refine((v) => v !== null, 'Montant HT obligatoire'), amount_vat: numField({ min: 0 }).transform((v) => v ?? '0'), notes: z.string().max(2000).default(''),
  });
  app.get('/invoices', read, async (req) => {
    const q = z.object({ status: z.enum(['a_payer', 'payee', 'annulee']).optional(), site_id: uuid.optional(), due_before: day.optional() }).parse(req.query);
    return (await db.query(`SELECT i.*, s.name AS supplier_name, si.code AS site_code, po.number AS po_number, (i.status='a_payer' AND i.due_date < current_date) AS overdue
      FROM supplier_invoice i JOIN supplier s ON s.id=i.supplier_id LEFT JOIN site si ON si.id=i.site_id LEFT JOIN purchase_order po ON po.id=i.purchase_order_id
      WHERE ($1::text IS NULL OR i.status=$1) AND ($2::uuid IS NULL OR i.site_id=$2) AND ($3::date IS NULL OR i.due_date <= $3) ORDER BY i.due_date LIMIT 1000`,
      [q.status ?? null, q.site_id ?? null, q.due_before ?? null])).rows;
  });
  app.post('/invoices', write, async (req) => {
    const b = sInvSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const sup = (await tx.query('SELECT payment_days FROM supplier WHERE id=$1', [b.supplier_id])).rows[0];
      if (!sup) throw new HttpError(400, 'Fournisseur inconnu.');
      let siteId = b.site_id, category = b.category;
      if (b.purchase_order_id) {
        const po = (await tx.query('SELECT * FROM purchase_order WHERE id=$1', [b.purchase_order_id])).rows[0];
        if (!po || po.supplier_id !== b.supplier_id) throw new HttpError(400, 'Commande inconnue ou d\'un autre fournisseur.');
        siteId = siteId ?? po.site_id; category = po.category;
      }
      const due = b.due_date ?? new Date(new Date(b.invoice_date + 'T12:00:00').getTime() + sup.payment_days * 86400000).toISOString().slice(0, 10);
      const ttc = new Decimal(b.amount_ht!).plus(b.amount_vat).toFixed(2);
      try {
        const r = (await tx.query(`INSERT INTO supplier_invoice(supplier_id, supplier_ref, site_id, purchase_order_id, category, invoice_date, due_date, amount_ht, amount_vat, amount_ttc, notes, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
          [b.supplier_id, b.supplier_ref, siteId, b.purchase_order_id, category, b.invoice_date, due, b.amount_ht, b.amount_vat, ttc, b.notes, req.user!.id])).rows[0];
        await audit(tx, { userId: req.user!.id, action: 'supplier_invoice.create', entity: 'supplier_invoice', entityId: r.id, details: { ref: b.supplier_ref, ttc }, ip: req.ip });
        return r;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Cette facture fournisseur est déjà enregistrée (même fournisseur, même numéro).');
        throw e;
      }
    });
  });
  app.patch('/invoices/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ status: z.enum(['a_payer', 'payee', 'annulee']), paid_on: optDay }).parse(req.body);
    const r = (await db.query(`UPDATE supplier_invoice SET status=$2, paid_on=CASE WHEN $2='payee' THEN COALESCE($3::date, current_date) ELSE NULL END WHERE id=$1 RETURNING *`, [id, b.status, b.paid_on])).rows[0];
    if (!r) throw new HttpError(404, 'Facture introuvable.');
    await audit(db, { userId: req.user!.id, action: `supplier_invoice.${b.status}`, entity: 'supplier_invoice', entityId: id, ip: req.ip });
    return r;
  });
  app.post('/invoices/:id/file', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { buffer, filename } = await readUpload(req, cfg.MAX_UPLOAD_MB);
    const f = await storeFile(db, cfg.STORAGE_DIR, { buffer, originalName: filename, category: 'piece_jointe', userId: req.user!.id, maxBytes: cfg.MAX_UPLOAD_MB * 1024 * 1024 });
    await db.query('UPDATE supplier_invoice SET file_id=$2 WHERE id=$1', [id, f.id]);
    return { ok: true };
  });
  app.get('/files/:fileId', read, async (req, reply) => {
    const { fileId } = z.object({ fileId: uuid }).parse(req.params);
    const linked = (await db.query('SELECT 1 FROM supplier_invoice WHERE file_id=$1 UNION SELECT 1 FROM delivery_note WHERE file_id=$1', [fileId])).rowCount;
    if (!linked) throw new HttpError(404, 'Fichier introuvable.');
    const f = (await readStoredFile(db, cfg.STORAGE_DIR, fileId))!;
    return reply.type(f.meta.mime_type).header('Content-Security-Policy', "default-src 'none'").header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.meta.original_name)}`).send(f.buffer);
  });

  // ---------- Prix fournisseurs : historique, import, écarts prévu / acheté ----------
  app.get('/prices', read, async (req) => {
    const q = z.object({ q: z.string().max(100).optional(), supplier_id: uuid.optional() }).parse(req.query);
    return (await db.query(`SELECT p.*, s.name AS supplier_name,
        LAG(p.unit_price) OVER (PARTITION BY p.supplier_id, lower(p.supplier_ref) ORDER BY p.price_date, p.checked_at) AS previous_price
      FROM supplier_price p JOIN supplier s ON s.id=p.supplier_id
      WHERE ($1::text IS NULL OR p.designation ILIKE '%'||$1||'%' OR p.supplier_ref ILIKE '%'||$1||'%' OR p.brand ILIKE '%'||$1||'%' OR p.ean = $1) AND ($2::uuid IS NULL OR p.supplier_id=$2)
      ORDER BY p.price_date DESC, p.checked_at DESC LIMIT 1000`, [q.q ?? null, q.supplier_id ?? null])).rows;
  });
  app.get('/variances', { preHandler: app.requirePerm('purchases.read', 'prices.cost.read') }, async () => {
    return (await db.query(`SELECT po.number, po.order_date, s.name AS supplier_name, si.code AS site_code, l.designation, l.supplier_ref, l.quantity, l.unit_price, l.planned_unit_cost,
        round((l.unit_price / l.planned_unit_cost - 1) * 100, 1) AS variance_pct, round((l.unit_price - l.planned_unit_cost) * l.quantity, 2) AS variance_amount
      FROM purchase_order_line l JOIN purchase_order po ON po.id=l.po_id JOIN supplier s ON s.id=po.supplier_id LEFT JOIN site si ON si.id=po.site_id
      WHERE l.planned_unit_cost > 0 AND po.status <> 'annulee' AND l.unit_price <> l.planned_unit_cost ORDER BY abs(l.unit_price / l.planned_unit_cost - 1) DESC LIMIT 500`)).rows;
  });
};
export default routes;
