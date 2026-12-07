import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { nextDocumentNumber } from '../sequences.js';
import { storeFile, readStoredFile } from '../files.js';
import { computeTotals } from '../../../shared/quote.js';
import {
  versionSchema, saveDraft, copyVersion, loadLines, toDocLines, libraryLine, getVersion, renderVersionPdf, archivePdf, event, STATUS_SQL,
} from '../quotes.js';
import { createSiteFromQuote, addBudget } from '../sites.js';
import { readUpload } from './prices.js';

const headerSchema = z.object({
  client_id: z.string().uuid('Client obligatoire'),
  title: z.string().trim().min(2, 'Objet obligatoire').max(300),
  template: z.enum(['particulier', 'professionnel', 'marche_public']).default('professionnel'),
  trade_code: z.string().max(10).nullable().optional().transform((v) => v || null),
  site_label: z.string().trim().max(150).default(''), site_line1: z.string().trim().max(300).default(''), site_line2: z.string().trim().max(300).default(''),
  site_postal: z.string().trim().max(10).default(''), site_city: z.string().trim().max(100).default(''),
  contact_name: z.string().trim().max(150).default(''),
});
const COST_FIELDS = ['unit_cost', 'cost_by_kind', 'hours_per_unit', 'total_cost'];
/** Totaux sans coûts ni marges (rôles sans droit « Voir les déboursés »). */
function publicTotals(t: ReturnType<typeof computeTotals>) {
  const { total_cost: _c, margin: _m, margin_pct: _p, ...rest } = t;
  return { ...rest, warnings: t.warnings.filter((w) => w.code !== 'sous_cout') };
}
const strip = <T extends Record<string, unknown>>(o: T, can: boolean): T => (can ? o : Object.fromEntries(Object.entries(o).filter(([k]) => !COST_FIELDS.includes(k))) as T);

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('quotes.read') };
  const write = { preHandler: app.requirePerm('quotes.write') };
  const validate = { preHandler: app.requirePerm('quotes.validate') };
  const canCost = (req: FastifyRequest) => req.perms.has('prices.cost.read');
  const ids = z.object({ id: z.string().uuid(), vid: z.string().uuid() });

  async function quoteRow(id: string) {
    const q = (await db.query(`SELECT q.*, c.name AS client_name FROM quote q JOIN client c ON c.id=q.client_id WHERE q.id=$1`, [id])).rows[0];
    if (!q) throw new HttpError(404, 'Devis introuvable.');
    return q;
  }
  /** Version « devis » courante (la plus récente hors avenants). */
  async function currentVersion(id: string) {
    return (await db.query(`SELECT * FROM quote_version WHERE quote_id=$1 AND kind='devis' ORDER BY version DESC LIMIT 1`, [id])).rows[0];
  }

  app.get('/', read, async (req) => {
    const q = z.object({
      q: z.string().max(100).optional(), status: z.enum(['brouillon', 'envoye', 'accepte', 'refuse', 'expire', 'annule', 'attente']).optional(),
      client_id: z.string().uuid().optional(), trade: z.string().max(10).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      archived: z.enum(['0', '1']).default('0'), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50),
      sort: z.enum(['number', 'date', 'client', 'total']).default('number'), dir: z.enum(['asc', 'desc']).default('desc'),
    }).parse(req.query);
    const where = ['q.is_archived = $1']; const p: unknown[] = [q.archived === '1'];
    if (q.q) { p.push(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(q.number ILIKE $${p.length} OR q.title ILIKE $${p.length} OR c.name ILIKE $${p.length} OR q.site_city ILIKE $${p.length})`); }
    if (q.status === 'attente') where.push(`${STATUS_SQL} = 'envoye'`);
    else if (q.status) { p.push(q.status); where.push(`${STATUS_SQL} = $${p.length}`); }
    if (q.client_id) { p.push(q.client_id); where.push(`q.client_id = $${p.length}`); }
    if (q.trade) { p.push(q.trade); where.push(`q.trade_code = $${p.length}`); }
    if (q.from) { p.push(q.from); where.push(`v.doc_date >= $${p.length}`); }
    if (q.to) { p.push(q.to); where.push(`v.doc_date <= $${p.length}`); }
    const from = `FROM quote q JOIN client c ON c.id=q.client_id
      JOIN LATERAL (SELECT * FROM quote_version x WHERE x.quote_id=q.id AND x.kind='devis' ORDER BY version DESC LIMIT 1) v ON true`;
    const w = where.join(' AND ');
    const agg = (await db.query(`SELECT count(*) n, COALESCE(sum(v.total_ht),0) ht ${from} WHERE ${w}`, p)).rows[0];
    const sort = { number: 'q.number', date: 'v.doc_date', client: 'lower(c.name)', total: 'v.total_ht' }[q.sort];
    p.push(q.pageSize, (q.page - 1) * q.pageSize);
    const { rows } = await db.query(
      `SELECT q.id, q.number, q.title, q.template, q.client_id, c.name AS client_name, q.site_city, v.version, v.doc_date, v.validity_days, v.total_ht, v.total_ttc,
              ${STATUS_SQL} AS status, (SELECT id FROM site s WHERE s.quote_id=q.id) AS site_id,
              (SELECT count(*) FROM quote_version a WHERE a.quote_id=q.id AND a.kind='avenant') AS amendments
         ${from} WHERE ${w} ORDER BY ${sort} ${q.dir} NULLS LAST, q.number DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    return { total: agg.n, total_ht: agg.ht, page: q.page, rows };
  });

  app.get('/library-line/:itemId', write, async (req) => {
    const { itemId } = z.object({ itemId: z.string().uuid() }).parse(req.params);
    const { template } = z.object({ template: z.string().default('professionnel') }).parse(req.query);
    return strip(await libraryLine(db, itemId, template), canCost(req));
  });

  app.post('/', write, async (req) => {
    const h = headerSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const c = (await tx.query('SELECT * FROM client WHERE id=$1', [h.client_id])).rows[0];
      if (!c) throw new HttpError(400, 'Client introuvable.');
      const s = (await tx.query('SELECT * FROM company_settings WHERE id=1')).rows[0];
      const number = await nextDocumentNumber(tx, 'devis');
      const q = (await tx.query(
        `INSERT INTO quote(number, client_id, title, template, trade_code, site_label, site_line1, site_line2, site_postal, site_city, contact_name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [number, h.client_id, h.title, h.template, h.trade_code, h.site_label, h.site_line1 || '', h.site_line2, h.site_postal, h.site_city, h.contact_name, req.user!.id])).rows[0];
      const v = (await tx.query(
        `INSERT INTO quote_version(quote_id, version, validity_days, intro_text, payment_terms, deposit_pct, created_by) VALUES ($1,1,$2,$3,$4,$5,$6) RETURNING id`,
        [q.id, s.quote_validity_days, s[`quote_intro_${h.template}`] ?? '', c.payment_terms || s.payment_terms, h.template === 'marche_public' ? 0 : s.default_deposit_pct, req.user!.id])).rows[0];
      await event(tx, q.id, v.id, req.user!.id, 'creation', { number });
      await audit(tx, { userId: req.user!.id, action: 'quote.create', entity: 'quote', entityId: q.id, details: { number }, ip: req.ip });
      return { id: q.id, number, version_id: v.id };
    });
  });

  app.get('/:id', read, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = await quoteRow(id);
    const versions = (await db.query(
      `SELECT v.id, v.version, v.kind, v.amendment_number, ${STATUS_SQL} AS status, v.doc_date, v.validity_days, v.total_ht, v.total_ttc, v.total_cost,
              v.frozen_at, v.sent_at, v.accepted_at, v.accepted_by_name, v.refused_reason, v.signature_file_id IS NOT NULL AS has_signature
         FROM quote_version v WHERE v.quote_id=$1 ORDER BY v.version`, [id])).rows.map((v) => strip(v, canCost(req)));
    const events = (await db.query(`SELECT e.at, e.event, e.details, u.full_name AS user_name, v.version FROM quote_event e
      LEFT JOIN app_user u ON u.id=e.user_id LEFT JOIN quote_version v ON v.id=e.version_id WHERE e.quote_id=$1 ORDER BY e.at DESC, e.id DESC`, [id])).rows;
    const site = (await db.query('SELECT id, code, status FROM site WHERE quote_id=$1', [id])).rows[0] ?? null;
    return { ...q, versions, events, site };
  });

  app.get('/:id/versions/:vid', read, async (req) => {
    const { id, vid } = ids.parse(req.params);
    const v = await getVersion(db, id, vid);
    const lines = await loadLines(db, vid);
    const totals = computeTotals(toDocLines(lines), { discount_pct: v.discount_pct, deposit_pct: v.deposit_pct });
    const c = canCost(req);
    const status = (await db.query(`SELECT ${STATUS_SQL} AS s FROM quote_version v WHERE id=$1`, [vid])).rows[0].s;
    return { ...strip(v, c), status, lines: lines.map((l) => strip(l, c)), totals: c ? totals : publicTotals(totals) };
  });

  app.put('/:id', write, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const h = headerSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const frozen = (await tx.query(`SELECT 1 FROM quote_version WHERE quote_id=$1 AND kind='devis' AND frozen_at IS NOT NULL`, [id])).rowCount;
      const cur = (await tx.query('SELECT * FROM quote WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw new HttpError(404, 'Devis introuvable.');
      if (frozen && (cur.client_id !== h.client_id || cur.template !== h.template)) throw new HttpError(409, 'Client et modèle ne peuvent plus changer une fois le devis envoyé (dupliquez-le).');
      const r = (await tx.query(
        `UPDATE quote SET client_id=$2, title=$3, template=$4, trade_code=$5, site_label=$6, site_line1=$7, site_line2=$8, site_postal=$9, site_city=$10, contact_name=$11, updated_at=now()
          WHERE id=$1 RETURNING *`, [id, h.client_id, h.title, h.template, h.trade_code, h.site_label, h.site_line1, h.site_line2, h.site_postal, h.site_city, h.contact_name])).rows[0];
      await event(tx, id, null, req.user!.id, 'entete_modifie');
      return r;
    });
  });

  app.put('/:id/versions/:vid', write, async (req) => {
    const { id, vid } = ids.parse(req.params);
    const body = versionSchema.parse(req.body);
    const totals = await withTx(db, async (tx) => {
      const t = await saveDraft(tx, id, vid, body, canCost(req));
      await event(tx, id, vid, req.user!.id, 'brouillon_enregistre', { total_ht: t.total_ht });
      return t;
    });
    return { totals: canCost(req) ? totals : publicTotals(totals) };
  });

  /** Envoi : contrôles, gel de la version, PDF archivé (preuve de ce qui a été envoyé). */
  async function freeze(tx: import('../db.js').Tx, id: string, vid: string, userId: string) {
    const v = await getVersion(tx, id, vid, true);
    if (v.frozen_at) return v;
    const lines = toDocLines(await loadLines(tx, vid));
    if (!lines.some((l) => l.line_type === 'item')) throw new HttpError(400, 'Le devis ne contient aucune ligne chiffrée.');
    const t = computeTotals(lines, { discount_pct: v.discount_pct, deposit_pct: v.deposit_pct });
    const blocking = t.warnings.filter((w) => w.code === 'sans_prix' || w.code === 'tva_manquante');
    if (blocking.length) throw new HttpError(400, `Impossible d'envoyer : ${blocking.map((w) => w.message).join(' ')}`);
    const company = (await tx.query('SELECT legal_name, siret, address_line1 FROM company_settings WHERE id=1')).rows[0];
    if (!company.legal_name || !company.siret || !company.address_line1) throw new HttpError(400, 'Complétez d\'abord la raison sociale, le SIRET et l\'adresse dans Paramètres.');
    if (v.kind === 'avenant' && !v.amendment_number) {
      await tx.query('UPDATE quote_version SET amendment_number=$2 WHERE id=$1', [vid, await nextDocumentNumber(tx, 'avenant')]);
    }
    // PDF définitif rendu puis archivé, et gel + référence du PDF posés en une seule mise à jour
    const pdf = await renderVersionPdf(tx, cfg.STORAGE_DIR, id, vid, true);
    const q = (await tx.query('SELECT number FROM quote WHERE id=$1', [id])).rows[0];
    const name = v.kind === 'avenant' ? `${(await tx.query('SELECT amendment_number FROM quote_version WHERE id=$1', [vid])).rows[0].amendment_number}.pdf` : `${q.number}-V${v.version}.pdf`;
    const fileId = await archivePdf(tx, cfg.STORAGE_DIR, pdf, name, userId);
    await tx.query('UPDATE quote_version SET frozen_at=now(), pdf_file_id=$2 WHERE id=$1', [vid, fileId]);
    return (await tx.query('SELECT * FROM quote_version WHERE id=$1', [vid])).rows[0];
  }

  app.post('/:id/versions/:vid/send', validate, async (req) => {
    const { id, vid } = ids.parse(req.params);
    return withTx(db, async (tx) => {
      const v = await getVersion(tx, id, vid, true);
      if (v.status !== 'brouillon') throw new HttpError(409, 'Seul un brouillon peut être envoyé.');
      await freeze(tx, id, vid, req.user!.id);
      await tx.query(`UPDATE quote_version SET status='envoye', sent_at=now() WHERE id=$1`, [vid]);
      await event(tx, id, vid, req.user!.id, 'envoye');
      await audit(tx, { userId: req.user!.id, action: 'quote.send', entity: 'quote', entityId: id, details: { version: v.version }, ip: req.ip });
      return { ok: true };
    });
  });

  /** Nouvelle version (modification après envoi/refus). Interdit après acceptation : avenant. */
  app.post('/:id/revise', write, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return withTx(db, async (tx) => {
      await tx.query('SELECT 1 FROM quote WHERE id=$1 FOR UPDATE', [id]);
      const cur = await currentVersion(id);
      if (!cur) throw new HttpError(404, 'Devis introuvable.');
      if (cur.status === 'brouillon') throw new HttpError(409, 'La version actuelle est encore un brouillon : modifiez-la directement.');
      if (cur.status === 'accepte') throw new HttpError(409, 'Devis accepté : toute modification passe par un avenant.');
      const max = (await tx.query('SELECT max(version) m FROM quote_version WHERE quote_id=$1', [id])).rows[0].m;
      const nv = await copyVersion(tx, cur.id, id, max + 1, req.user!.id);
      if (cur.status === 'envoye') await tx.query(`UPDATE quote_version SET status='remplace' WHERE id=$1`, [cur.id]);
      await event(tx, id, nv.id, req.user!.id, 'nouvelle_version', { depuis: cur.version, version: max + 1 });
      await audit(tx, { userId: req.user!.id, action: 'quote.revise', entity: 'quote', entityId: id, details: { version: max + 1 }, ip: req.ip });
      return { version_id: nv.id, version: max + 1 };
    });
  });

  app.post('/:id/versions/:vid/signature', validate, async (req) => {
    const { id, vid } = ids.parse(req.params);
    const v = await getVersion(db, id, vid);
    if (v.status === 'accepte') throw new HttpError(409, 'Version déjà acceptée.');
    const { buffer, filename } = await readUpload(req, 5);
    const f = await storeFile(db, cfg.STORAGE_DIR, { buffer, originalName: filename, category: 'logo', userId: req.user!.id, maxBytes: 5 * 1024 * 1024 });
    await db.query('UPDATE quote_version SET signature_file_id=$2 WHERE id=$1', [vid, f.id]);
    return { ok: true };
  });

  app.post('/:id/versions/:vid/accept', validate, async (req) => {
    const { id, vid } = ids.parse(req.params);
    const b = z.object({
      accepted_by_name: z.string().trim().min(2, 'Nom du signataire obligatoire').max(150),
      accepted_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      note: z.string().trim().max(1000).default(''),
      create_site: z.boolean().default(true),
    }).parse(req.body);
    return withTx(db, async (tx) => {
      await tx.query('SELECT 1 FROM quote WHERE id=$1 FOR UPDATE', [id]);
      const v = await getVersion(tx, id, vid, true);
      const status = (await tx.query(`SELECT ${STATUS_SQL} AS s FROM quote_version v WHERE id=$1`, [vid])).rows[0].s;
      if (!['brouillon', 'envoye'].includes(status)) throw new HttpError(409, status === 'expire' ? 'Devis expiré : créez une nouvelle version avant acceptation.' : 'Cette version ne peut pas être acceptée.');
      if (v.kind === 'devis') {
        const other = (await tx.query(`SELECT 1 FROM quote_version WHERE quote_id=$1 AND kind='devis' AND status='accepte'`, [id])).rowCount;
        if (other) throw new HttpError(409, 'Une version de ce devis est déjà acceptée.');
        const latest = await currentVersion(id);
        if (latest.id !== vid) throw new HttpError(409, 'Seule la dernière version peut être acceptée.');
      } else {
        const base = (await tx.query(`SELECT 1 FROM quote_version WHERE quote_id=$1 AND kind='devis' AND status='accepte'`, [id])).rowCount;
        if (!base) throw new HttpError(409, 'Le devis initial doit être accepté avant l\'avenant.');
      }
      await freeze(tx, id, vid, req.user!.id);
      await tx.query(`UPDATE quote_version SET status='accepte', accepted_at=$2::date, accepted_by_name=$3, accepted_note=$4, sent_at=COALESCE(sent_at, now()) WHERE id=$1`,
        [vid, b.accepted_at ?? new Date().toISOString().slice(0, 10), b.accepted_by_name, b.note]);
      await tx.query(`UPDATE client SET status='client', updated_at=now() WHERE id=(SELECT client_id FROM quote WHERE id=$1) AND status='prospect'`, [id]);
      let siteId: string | null = null;
      if (v.kind === 'devis' && b.create_site) siteId = await createSiteFromQuote(tx, id, vid, req.user!.id);
      if (v.kind === 'avenant') {
        const site = (await tx.query('SELECT id FROM site WHERE quote_id=$1', [id])).rows[0];
        const num = (await tx.query('SELECT amendment_number FROM quote_version WHERE id=$1', [vid])).rows[0].amendment_number;
        if (site) { await addBudget(tx, site.id, vid, 'avenant', req.user!.id, `Avenant ${num}`); siteId = site.id; }
      }
      await event(tx, id, vid, req.user!.id, 'accepte', { par: b.accepted_by_name, chantier: siteId });
      await audit(tx, { userId: req.user!.id, action: 'quote.accept', entity: 'quote', entityId: id, details: { version: v.version, kind: v.kind, site_id: siteId }, ip: req.ip });
      return { ok: true, site_id: siteId };
    });
  });

  app.post('/:id/versions/:vid/refuse', validate, async (req) => {
    const { id, vid } = ids.parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().max(1000).default('') }).parse(req.body);
    return withTx(db, async (tx) => {
      const v = await getVersion(tx, id, vid, true);
      if (v.status !== 'envoye') throw new HttpError(409, 'Seul un devis envoyé peut être refusé.');
      await tx.query(`UPDATE quote_version SET status='refuse', refused_at=now(), refused_reason=$2 WHERE id=$1`, [vid, reason]);
      await event(tx, id, vid, req.user!.id, 'refuse', { motif: reason });
      await audit(tx, { userId: req.user!.id, action: 'quote.refuse', entity: 'quote', entityId: id, ip: req.ip });
      return { ok: true };
    });
  });

  app.post('/:id/cancel', validate, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return withTx(db, async (tx) => {
      const cur = await currentVersion(id);
      if (!cur || cur.status === 'accepte') throw new HttpError(409, 'Un devis accepté ne peut pas être annulé.');
      await tx.query(`UPDATE quote_version SET status='annule' WHERE id=$1`, [cur.id]);
      await event(tx, id, cur.id, req.user!.id, 'annule');
      return { ok: true };
    });
  });

  app.post('/:id/duplicate', write, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { client_id } = z.object({ client_id: z.string().uuid().optional() }).parse(req.body ?? {});
    return withTx(db, async (tx) => {
      const q = (await tx.query('SELECT * FROM quote WHERE id=$1', [id])).rows[0];
      if (!q) throw new HttpError(404, 'Devis introuvable.');
      const cur = await currentVersion(id);
      const number = await nextDocumentNumber(tx, 'devis');
      const nq = (await tx.query(
        `INSERT INTO quote(number, client_id, title, template, trade_code, site_label, site_line1, site_line2, site_postal, site_city, contact_name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [number, client_id ?? q.client_id, `${q.title} (copie)`, q.template, q.trade_code, q.site_label, q.site_line1, q.site_line2, q.site_postal, q.site_city, client_id ? '' : q.contact_name, req.user!.id])).rows[0];
      const nv = await copyVersion(tx, cur.id, nq.id, 1, req.user!.id);
      await event(tx, nq.id, nv.id, req.user!.id, 'creation', { copie_de: q.number });
      await audit(tx, { userId: req.user!.id, action: 'quote.duplicate', entity: 'quote', entityId: nq.id, details: { source: q.number, number }, ip: req.ip });
      return { id: nq.id, number };
    });
  });

  app.post('/:id/amendments', write, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return withTx(db, async (tx) => {
      await tx.query('SELECT 1 FROM quote WHERE id=$1 FOR UPDATE', [id]);
      const acc = (await tx.query(`SELECT * FROM quote_version WHERE quote_id=$1 AND kind='devis' AND status='accepte'`, [id])).rows[0];
      if (!acc) throw new HttpError(409, 'Un avenant ne peut être créé que sur un devis accepté.');
      const draft = (await tx.query(`SELECT id FROM quote_version WHERE quote_id=$1 AND kind='avenant' AND status='brouillon'`, [id])).rows[0];
      if (draft) throw new HttpError(409, 'Un avenant est déjà en cours de rédaction.');
      const max = (await tx.query('SELECT max(version) m FROM quote_version WHERE quote_id=$1', [id])).rows[0].m;
      const nv = await copyVersion(tx, acc.id, id, max + 1, req.user!.id, 'avenant', false);
      await event(tx, id, nv.id, req.user!.id, 'avenant_cree');
      return { version_id: nv.id };
    });
  });

  app.get('/:id/versions/:vid/pdf', read, async (req, reply) => {
    const { id, vid } = ids.parse(req.params);
    const { archive } = z.object({ archive: z.enum(['0', '1']).default('0') }).parse(req.query);
    const v = await getVersion(db, id, vid);
    const q = await quoteRow(id);
    let buf: Buffer;
    if (archive === '1') {
      if (!v.pdf_file_id) throw new HttpError(404, 'Aucun PDF archivé pour cette version (brouillon).');
      buf = (await readStoredFile(db, cfg.STORAGE_DIR, v.pdf_file_id))!.buffer;
    } else {
      buf = await renderVersionPdf(db, cfg.STORAGE_DIR, id, vid);
    }
    const name = v.kind === 'avenant' ? `${v.amendment_number ?? 'avenant-brouillon'}.pdf` : `${q.number}${v.version > 1 ? `-V${v.version}` : ''}.pdf`;
    return reply.type('application/pdf').header('Content-Disposition', `inline; filename="${name}"`).send(buf);
  });

  app.post('/:id/archive', write, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { archived } = z.object({ archived: z.boolean() }).parse(req.body);
    await db.query('UPDATE quote SET is_archived=$2 WHERE id=$1', [id, archived]);
    await event(db, id, null, req.user!.id, archived ? 'archive' : 'desarchive');
    return { ok: true };
  });
};
export default routes;
