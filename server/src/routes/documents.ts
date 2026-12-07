import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../app.js';
import { audit } from '../audit.js';
import { readStoredFile } from '../files.js';
import { loadCompany } from '../pdf/base.js';
import { renderReceptionPv, renderReserves, renderEntry, renderDeliveryNote, renderCostingSheet, renderDoe } from '../pdf/site-docs.js';
import { loadLines, toDocLines } from '../quotes.js';

const uuid = z.string().uuid();
const pdf = (reply: import('fastify').FastifyReply, buf: Buffer, name: string, inline = true) =>
  reply.type('application/pdf').header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name}"`).send(buf);

/** Documents PDF générés : PV de réception, réserves, comptes rendus, bons de réception, feuille de chiffrage, DOE. */
const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const siteRead = { preHandler: app.requirePerm('sites.read') };
  async function site(id: string) {
    const s = (await db.query('SELECT * FROM site WHERE id=$1', [id])).rows[0];
    if (!s) throw new HttpError(404, 'Chantier introuvable.');
    return { s, client: (await db.query('SELECT * FROM client WHERE id=$1', [s.client_id])).rows[0] };
  }
  const reserves = async (id: string) => (await db.query(`SELECT * FROM site_entry WHERE site_id=$1 AND kind='reserve' ORDER BY entry_date, created_at`, [id])).rows;

  app.get('/sites/:id/pv-reception.pdf', siteRead, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { withReserves } = z.object({ withReserves: z.enum(['0', '1']).default('1') }).parse(req.query);
    const { s, client } = await site(id);
    const { company, logo } = await loadCompany(db, cfg.STORAGE_DIR);
    return pdf(reply, await renderReceptionPv({ site: s, client, reserves: await reserves(id), company, logo, withReserves: withReserves === '1' }), `PV-reception-${s.code}.pdf`);
  });
  app.get('/sites/:id/reserves.pdf', siteRead, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { s } = await site(id);
    const { company, logo } = await loadCompany(db, cfg.STORAGE_DIR);
    return pdf(reply, await renderReserves({ site: s, reserves: await reserves(id), company, logo }), `reserves-${s.code}.pdf`);
  });
  app.get('/sites/:id/entries/:eid.pdf', siteRead, async (req, reply) => {
    const { id, eid } = z.object({ id: uuid, eid: uuid }).parse(req.params);
    const { s } = await site(id);
    const e = (await db.query('SELECT e.*, u.full_name AS author_name FROM site_entry e LEFT JOIN app_user u ON u.id=e.created_by WHERE e.id=$2 AND e.site_id=$1', [id, eid])).rows[0];
    if (!e) throw new HttpError(404, 'Élément introuvable.');
    const { company, logo } = await loadCompany(db, cfg.STORAGE_DIR);
    return pdf(reply, await renderEntry({ site: s, entry: e, company, logo }), `${e.kind}-${s.code}.pdf`);
  });

  /** DOE : PV + réserves générés, puis documents et photos cochés « DOE » sur le chantier. */
  app.get('/sites/:id/doe.pdf', siteRead, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { s, client } = await site(id);
    const { company, logo } = await loadCompany(db, cfg.STORAGE_DIR);
    const res = await reserves(id);
    const parts: { section: string; title: string; mime: string; buffer: Buffer | null }[] = [
      { section: '1. Réception', title: 'Procès-verbal de réception', mime: 'application/pdf', buffer: await renderReceptionPv({ site: s, client, reserves: res, company, logo, withReserves: true }) },
    ];
    if (res.length) parts.push({ section: '1. Réception', title: 'Liste des réserves et levées', mime: 'application/pdf', buffer: await renderReserves({ site: s, reserves: res, company, logo }) });
    const entries = (await db.query(`SELECT e.*, f.mime_type FROM site_entry e JOIN stored_file f ON f.id=e.file_id WHERE e.site_id=$1 AND e.include_doe ORDER BY e.kind, e.doc_category, e.entry_date`, [id])).rows;
    const sectionOf = (e: Record<string, string>) => e.kind === 'photo' ? '4. Photographies' : /plan/i.test(e.doc_category) ? '3. Plans' : /pv|essai|contr[ôo]le|attestation|garantie/i.test(e.doc_category) ? '5. PV, essais et garanties' : '2. Fiches techniques et notices';
    for (const e of entries) {
      const f = await readStoredFile(db, cfg.STORAGE_DIR, e.file_id);
      parts.push({ section: sectionOf(e), title: e.title || e.doc_category || (e.kind === 'photo' ? `Photo ${e.phase ?? ''}` : 'Document'), mime: e.mime_type, buffer: f?.buffer ?? null });
    }
    parts.sort((a, b) => a.section.localeCompare(b.section));
    const { buffer, toc } = await renderDoe({ site: s, client, company, logo, parts });
    await audit(db, { userId: req.user!.id, action: 'site.doe', entity: 'site', entityId: id, details: { pieces: toc.length, non_integres: toc.filter((t) => !t.page).length }, ip: req.ip });
    reply.header('X-Doe-Missing', String(toc.filter((t) => !t.page).length));
    return pdf(reply, buffer, `DOE-${s.code}.pdf`, false);
  });

  app.get('/deliveries/:id.pdf', { preHandler: app.requirePerm('purchases.read') }, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const delivery = (await db.query('SELECT * FROM delivery_note WHERE id=$1', [id])).rows[0];
    if (!delivery) throw new HttpError(404, 'Réception introuvable.');
    const po = (await db.query('SELECT * FROM purchase_order WHERE id=$1', [delivery.po_id])).rows[0];
    const lines = (await db.query(`SELECT l.*, COALESCE((SELECT quantity FROM delivery_line d WHERE d.po_line_id=l.id AND d.delivery_id=$2),0) AS received_now,
        l.quantity - COALESCE((SELECT sum(d.quantity) FROM delivery_line d JOIN delivery_note n ON n.id=d.delivery_id WHERE d.po_line_id=l.id AND (n.received_on, n.created_at) <= ($3::date, $4::timestamptz)),0) AS remaining
      FROM purchase_order_line l WHERE po_id=$1 ORDER BY sort`, [po.id, id, delivery.received_on, delivery.created_at])).rows;
    const supplier = (await db.query('SELECT * FROM supplier WHERE id=$1', [po.supplier_id])).rows[0];
    const s = po.site_id ? (await db.query('SELECT code, name FROM site WHERE id=$1', [po.site_id])).rows[0] : null;
    const { company, logo } = await loadCompany(db, cfg.STORAGE_DIR);
    return pdf(reply, await renderDeliveryNote({ po, delivery, lines, supplier, site: s, company, logo }), `reception-${po.number}.pdf`);
  });

  app.get('/quotes/:id/versions/:vid/costing.pdf', { preHandler: app.requirePerm('quotes.read', 'prices.cost.read') }, async (req, reply) => {
    const { id, vid } = z.object({ id: uuid, vid: uuid }).parse(req.params);
    const quote = (await db.query('SELECT * FROM quote WHERE id=$1', [id])).rows[0];
    const version = (await db.query('SELECT * FROM quote_version WHERE id=$1 AND quote_id=$2', [vid, id])).rows[0];
    if (!quote || !version) throw new HttpError(404, 'Devis introuvable.');
    const lines = await loadLines(db, vid);
    const { company } = await loadCompany(db, cfg.STORAGE_DIR);
    return pdf(reply, await renderCostingSheet({ quote, version, lines: toDocLines(lines).map((l, i) => ({ ...lines[i], ...l })), company }), `chiffrage-${quote.number}.pdf`);
  });
};
export default routes;
