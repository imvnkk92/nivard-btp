import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { withTx, type Tx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { numField } from '../prices.js';
import { storeFile, readStoredFile } from '../files.js';
import { nextDocumentNumber } from '../sequences.js';
import { libraryLine, saveDraft, versionSchema } from '../quotes.js';
import { parseWorkbook, suggest, loadLibrary, lineAlerts, buildCompleted, AUTO_THRESHOLD, ALERT_LABELS, type SheetMeta } from '../dpgf.js';
import { similarity, unitFamily } from '../textmatch.js';
import { writeXlsx } from '../excel.js';
import { readUpload } from './prices.js';

const uuid = z.string().uuid();

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('tenders.read') };
  const write = { preHandler: app.requirePerm('tenders.write', 'prices.cost.read') };
  const canCost = (req: FastifyRequest) => req.perms.has('prices.cost.read');

  async function refreshAlerts(tx: Tx | typeof db, importId: string, lineId?: string) {
    const lines = (await tx.query(`SELECT l.*, p.unit_code AS price_unit_code FROM dpgf_line l LEFT JOIN price_item p ON p.id=l.price_item_id WHERE l.import_id=$1 ${lineId ? 'AND l.id=$2' : ''}`, lineId ? [importId, lineId] : [importId])).rows;
    for (const l of lines) {
      const alerts = lineAlerts({ ...l, unit_ambiguous: l.alerts.includes('unite_a_verifier') && !l.validated });
      if (l.kind === 'item' && !l.cctp_article_id && l.alerts.includes('sans_cctp')) alerts.push('sans_cctp');
      await tx.query('UPDATE dpgf_line SET alerts=$2 WHERE id=$1', [l.id, alerts]);
    }
  }

  /** Applique un ouvrage de la bibliothèque à une ligne : prix + déboursé figés (modifiables ensuite). */
  async function applyItem(tx: Tx, lineId: string, itemId: string, template: string, source: 'bibliotheque' = 'bibliotheque', score?: number) {
    const snap = await libraryLine(tx, itemId, template);
    await tx.query(`UPDATE dpgf_line SET price_item_id=$2, unit_price=$3, unit_cost=$4, cost_by_kind=$5, hours_per_unit=$6, price_source=$7, match_score=COALESCE($8, match_score) WHERE id=$1`,
      [lineId, itemId, snap.unit_price, snap.unit_cost, JSON.stringify(snap.cost_by_kind), snap.hours_per_unit, source, score ?? null]);
  }

  app.get('/', read, async () => (await db.query(`SELECT d.*, t.title AS tender_title,
      (SELECT count(*) FROM dpgf_line l WHERE l.import_id=d.id AND l.kind='item') AS items,
      (SELECT count(*) FROM dpgf_line l WHERE l.import_id=d.id AND l.kind='item' AND l.validated) AS validated
    FROM dpgf_import d LEFT JOIN tender t ON t.id=d.tender_id ORDER BY d.created_at DESC`)).rows);

  app.post('/import', write, async (req) => {
    let buffer: Buffer | null = null, filename = '';
    const fields: Record<string, string> = {};
    for await (const part of req.parts()) {
      if (part.type === 'file') { buffer = await part.toBuffer(); filename = part.filename; if (part.file.truncated) throw new HttpError(400, 'Fichier trop volumineux.'); }
      else fields[part.fieldname] = String(part.value);
    }
    if (!buffer) throw new HttpError(400, 'Aucun fichier reçu.');
    if (!/\.xlsx$/i.test(filename)) throw new HttpError(400, 'Format attendu : Excel .xlsx (enregistrez les .xls au format .xlsx).');
    const f = z.object({ tender_id: uuid.optional(), template: z.enum(['particulier', 'professionnel', 'marche_public']).default('marche_public') }).parse(fields);
    const units = new Set((await db.query('SELECT code FROM unit WHERE is_active')).rows.map((r) => r.code as string));
    const parsed = await parseWorkbook(buffer, units);
    const lib = await loadLibrary(db);
    return withTx(db, async (tx) => {
      const file = await storeFile(tx as unknown as typeof db, cfg.STORAGE_DIR, { buffer: buffer!, originalName: filename, category: 'piece_jointe', userId: req.user!.id, maxBytes: cfg.MAX_UPLOAD_MB * 1024 * 1024 });
      const imp = (await tx.query(`INSERT INTO dpgf_import(tender_id, file_id, original_name, template, sheets, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [f.tender_id ?? null, file.id, filename, f.template, JSON.stringify(parsed.sheets), req.user!.id])).rows[0];
      let auto = 0;
      for (const [i, l] of parsed.lines.entries()) {
        const sugg = l.kind === 'item' ? suggest(l, lib) : [];
        const fromFile = l.source_unit_price !== null && l.source_unit_price > 0;
        const row = (await tx.query(
          `INSERT INTO dpgf_line(import_id, sort, sheet_name, row_number, kind, level, code, designation, unit_raw, unit_code, quantity_source, quantity, source_unit_price, source_total,
             unit_price, price_source, suggestions, alerts) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
          [imp.id, i, l.sheet_name, l.row_number, l.kind, l.level, l.code, l.designation, l.unit_raw, l.unit_code, l.quantity_source, l.source_unit_price, l.source_total,
            fromFile ? l.source_unit_price : null, fromFile ? 'fichier' : 'aucun', JSON.stringify(sugg), l.unit_ambiguous ? ['unite_a_verifier'] : []])).rows[0];
        const best = sugg[0];
        if (!fromFile && best && best.score >= AUTO_THRESHOLD && best.same_unit) { await applyItem(tx, row.id, best.id, f.template, 'bibliotheque', best.score); auto++; }
      }
      await refreshAlerts(tx, imp.id);
      await audit(tx, { userId: req.user!.id, action: 'dpgf.import', entity: 'dpgf_import', entityId: imp.id, details: { fichier: filename, lignes: parsed.lines.length, auto }, ip: req.ip });
      return { id: imp.id, sheets: parsed.sheets.map((s) => s.name), ignored_sheets: parsed.ignored, lines: parsed.lines.length, items: parsed.lines.filter((l) => l.kind === 'item').length, auto_priced: auto };
    });
  });

  app.get('/:id', read, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const imp = (await db.query('SELECT d.*, t.title AS tender_title, q.number AS quote_number FROM dpgf_import d LEFT JOIN tender t ON t.id=d.tender_id LEFT JOIN quote q ON q.id=d.quote_id WHERE d.id=$1', [id])).rows[0];
    if (!imp) throw new HttpError(404, 'Import introuvable.');
    const lines = (await db.query(`SELECT l.*, p.code AS item_code, p.designation AS item_designation, p.reliability AS item_reliability, a.number AS cctp_number, a.title AS cctp_title, a.page AS cctp_page
      FROM dpgf_line l LEFT JOIN price_item p ON p.id=l.price_item_id LEFT JOIN cctp_article a ON a.id=l.cctp_article_id WHERE l.import_id=$1 ORDER BY sort`, [id])).rows;
    let total = new Decimal(0), cost = new Decimal(0), covered = new Decimal(0);
    const counts: Record<string, number> = {};
    for (const l of lines) {
      if (l.kind !== 'item') continue;
      if (l.quantity !== null && l.unit_price !== null) total = total.plus(new Decimal(l.quantity).mul(l.unit_price).toDecimalPlaces(2));
      if (l.quantity !== null && l.unit_cost !== null && l.unit_price !== null) { cost = cost.plus(new Decimal(l.quantity).mul(l.unit_cost)); covered = covered.plus(new Decimal(l.quantity).mul(l.unit_price).toDecimalPlaces(2)); }
      for (const a of l.alerts) counts[a] = (counts[a] ?? 0) + 1;
    }
    const exports = (await db.query('SELECT id, version, total_ht, created_at FROM dpgf_export WHERE import_id=$1 ORDER BY version DESC', [id])).rows;
    const c = canCost(req);
    return {
      ...imp, exports, alert_labels: ALERT_LABELS, alert_counts: counts,
      // Marge calculée uniquement sur les lignes dont le coût est connu ; couverture indiquée
      summary: { total_ht: total.toFixed(2), cost: c ? cost.toDecimalPlaces(2).toFixed(2) : null,
        margin_pct: c && covered.gt(0) ? covered.minus(cost).div(covered).mul(100).toDecimalPlaces(2).toFixed(2) : null,
        cost_coverage_pct: c && total.gt(0) ? covered.div(total).mul(100).toDecimalPlaces(1).toFixed(1) : null },
      lines: lines.map((l) => (c ? l : { ...l, unit_cost: undefined, cost_by_kind: undefined })),
    };
  });

  app.patch('/:id/lines/:lid', write, async (req) => {
    const { id, lid } = z.object({ id: uuid, lid: uuid }).parse(req.params);
    const b = z.object({
      quantity: numField({ min: 0 }).optional(), unit_price: numField({ min: 0 }).optional(), price_item_id: uuid.nullable().optional(),
      unit_code: z.string().max(10).nullable().optional(), validated: z.boolean().optional(), note: z.string().max(1000).optional(),
    }).parse(req.body);
    return withTx(db, async (tx) => {
      const l = (await tx.query('SELECT l.*, d.template FROM dpgf_line l JOIN dpgf_import d ON d.id=l.import_id WHERE l.id=$1 AND l.import_id=$2 FOR UPDATE', [lid, id])).rows[0];
      if (!l) throw new HttpError(404, 'Ligne introuvable.');
      if (b.price_item_id) await applyItem(tx, lid, b.price_item_id, l.template);
      if (b.price_item_id === null) await tx.query(`UPDATE dpgf_line SET price_item_id=NULL, unit_cost=NULL, cost_by_kind=NULL, hours_per_unit=NULL, price_source='manuel' WHERE id=$1`, [lid]);
      if (b.unit_price !== undefined) await tx.query(`UPDATE dpgf_line SET unit_price=$2, price_source=CASE WHEN $2::numeric IS NULL THEN 'aucun' ELSE 'manuel' END WHERE id=$1`, [lid, b.unit_price]);
      if (b.quantity !== undefined) await tx.query('UPDATE dpgf_line SET quantity=$2 WHERE id=$1', [lid, b.quantity]);
      if (b.unit_code !== undefined) {
        if (b.unit_code && !(await tx.query('SELECT 1 FROM unit WHERE code=$1', [b.unit_code])).rowCount) throw new HttpError(400, 'Unité inconnue.');
        await tx.query(`UPDATE dpgf_line SET unit_code=$2, alerts=array_remove(alerts, 'unite_a_verifier') WHERE id=$1`, [lid, b.unit_code]);
      }
      if (b.note !== undefined) await tx.query('UPDATE dpgf_line SET note=$2 WHERE id=$1', [lid, b.note]);
      if (b.validated !== undefined) {
        const cur = (await tx.query('SELECT quantity, unit_price, kind FROM dpgf_line WHERE id=$1', [lid])).rows[0];
        if (b.validated && cur.kind === 'item' && (cur.quantity === null || cur.unit_price === null)) throw new HttpError(400, 'Quantité et prix requis pour valider la ligne.');
        await tx.query(`UPDATE dpgf_line SET validated=$2, alerts = CASE WHEN $2 THEN array_remove(alerts, 'unite_a_verifier') ELSE alerts END WHERE id=$1`, [lid, b.validated]);
      }
      await refreshAlerts(tx, id, lid);
      return (await tx.query('SELECT * FROM dpgf_line WHERE id=$1', [lid])).rows[0];
    });
  });

  /** Validation groupée : uniquement les lignes chiffrées, avec quantité, sans alerte bloquante. */
  app.post('/:id/validate-lines', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = await db.query(`UPDATE dpgf_line SET validated=true WHERE import_id=$1 AND kind='item' AND NOT validated AND quantity IS NOT NULL AND unit_price IS NOT NULL
      AND NOT (alerts && ARRAY['unite_inconnue','unite_differente','unite_a_verifier','prix_sous_cout']::text[]) RETURNING id`, [id]);
    await refreshAlerts(db, id);
    return { validated: r.rowCount };
  });

  app.get('/:id/original', read, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const imp = (await db.query('SELECT file_id, original_name FROM dpgf_import WHERE id=$1', [id])).rows[0];
    if (!imp) throw new HttpError(404, 'Import introuvable.');
    const f = (await readStoredFile(db, cfg.STORAGE_DIR, imp.file_id))!;
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(imp.original_name)}`).send(f.buffer);
  });

  /** Fichier complété : nouvelle version, l'original n'est jamais modifié. */
  app.post('/:id/export', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTx(db, async (tx) => {
      const imp = (await tx.query('SELECT * FROM dpgf_import WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!imp) throw new HttpError(404, 'Import introuvable.');
      const orig = (await readStoredFile(db, cfg.STORAGE_DIR, imp.file_id))!;
      const lines = (await tx.query('SELECT sheet_name, row_number, kind, quantity, quantity_source, unit_price FROM dpgf_line WHERE import_id=$1 ORDER BY sort', [id])).rows;
      const { buffer, total } = await buildCompleted(orig.buffer, imp.sheets as SheetMeta[], lines);
      const version = Number((await tx.query('SELECT COALESCE(max(version),0) v FROM dpgf_export WHERE import_id=$1', [id])).rows[0].v) + 1;
      const name = imp.original_name.replace(/\.xlsx$/i, '') + `-NIVARD-v${version}.xlsx`;
      const fileId = (await storeFile(tx as unknown as typeof db, cfg.STORAGE_DIR, { buffer, originalName: name, category: 'piece_jointe', userId: req.user!.id, maxBytes: 100 * 1024 * 1024 })).id;
      const ex = (await tx.query('INSERT INTO dpgf_export(import_id, version, file_id, total_ht, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [id, version, fileId, total, req.user!.id])).rows[0];
      await tx.query(`UPDATE dpgf_import SET status='chiffrage' WHERE id=$1 AND status='analyse'`, [id]);
      await audit(tx, { userId: req.user!.id, action: 'dpgf.export', entity: 'dpgf_import', entityId: id, details: { version, total }, ip: req.ip });
      return { id: ex.id, version, total_ht: total, name };
    });
  });
  app.get('/:id/exports/:eid', read, async (req, reply) => {
    const { id, eid } = z.object({ id: uuid, eid: uuid }).parse(req.params);
    const e = (await db.query('SELECT e.file_id, f.original_name FROM dpgf_export e JOIN stored_file f ON f.id=e.file_id WHERE e.id=$2 AND e.import_id=$1', [id, eid])).rows[0];
    if (!e) throw new HttpError(404, 'Export introuvable.');
    const f = (await readStoredFile(db, cfg.STORAGE_DIR, e.file_id))!;
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(e.original_name)}`).send(f.buffer);
  });

  /** Tableau de contrôle : source, quantité, prix proposé, déboursé, alertes. */
  app.get('/:id/control.xlsx', { preHandler: app.requirePerm('tenders.read', 'prices.cost.read') }, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const rows = (await db.query(`SELECT l.*, p.code AS item_code, a.number AS cctp_number FROM dpgf_line l LEFT JOIN price_item p ON p.id=l.price_item_id LEFT JOIN cctp_article a ON a.id=l.cctp_article_id
      WHERE l.import_id=$1 AND l.kind='item' ORDER BY sort`, [id])).rows.map((l) => ({
      source: `${l.sheet_name}!L${l.row_number}`, code: l.code, designation: l.designation, unite: l.unit_raw, qte_fichier: l.quantity_source, qte_retenue: l.quantity,
      pu: l.unit_price, origine_prix: l.price_source, ouvrage: l.item_code ?? '', score: l.match_score, debourse: l.unit_cost,
      total: l.quantity !== null && l.unit_price !== null ? new Decimal(l.quantity).mul(l.unit_price).toDecimalPlaces(2).toFixed(2) : '',
      cctp: l.cctp_number ?? '', valide: l.validated ? 'oui' : 'non', alertes: l.alerts.map((a: string) => ALERT_LABELS[a] ?? a).join(' ; '), note: l.note,
    }));
    const buf = await writeXlsx([{ name: 'Contrôle', rows, columns: [
      { header: 'Source (feuille!ligne)', key: 'source', width: 18 }, { header: 'N°', key: 'code', width: 10 }, { header: 'Désignation', key: 'designation', width: 50 },
      { header: 'Unité', key: 'unite', width: 7 }, { header: 'Qté fichier', key: 'qte_fichier', num: true }, { header: 'Qté retenue', key: 'qte_retenue', num: true },
      { header: 'PU HT proposé', key: 'pu', num: true }, { header: 'Origine du prix', key: 'origine_prix' }, { header: 'Ouvrage NIVARD', key: 'ouvrage' }, { header: 'Score', key: 'score', num: true },
      { header: 'Prix de revient', key: 'debourse', num: true }, { header: 'Total HT', key: 'total', num: true }, { header: 'Art. CCTP', key: 'cctp' }, { header: 'Validée', key: 'valide' },
      { header: 'Alertes', key: 'alertes', width: 40 }, { header: 'Note', key: 'note', width: 30 },
    ] }]);
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', 'attachment; filename="tableau-de-controle.xlsx"').send(buf);
  });

  /** Rapprochement DPGF ↔ CCTP : par numéro d'article, puis par similarité de libellé. */
  app.post('/:id/link-cctp', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { document_id } = z.object({ document_id: uuid }).parse(req.body);
    return withTx(db, async (tx) => {
      const arts = (await tx.query('SELECT * FROM cctp_article WHERE document_id=$1 ORDER BY sort', [document_id])).rows;
      if (!arts.length) throw new HttpError(400, 'Aucun article CCTP extrait de ce document.');
      const lines = (await tx.query(`SELECT * FROM dpgf_line WHERE import_id=$1 AND kind='item'`, [id])).rows;
      const used = new Set<string>();
      const report: { line: string; article: string | null; method: string; issues: string[] }[] = [];
      for (const l of lines) {
        let art = l.code ? arts.find((a) => a.number === l.code.replace(/\.$/, '')) : undefined;
        let method = 'numero';
        if (!art) {
          const scored = arts.map((a) => ({ a, s: similarity(l.designation, `${a.title} ${a.body.slice(0, 300)}`) })).sort((x, y) => y.s - x.s)[0];
          if (scored && scored.s >= 0.35) { art = scored.a; method = `libelle (${scored.s})`; }
        }
        const issues: string[] = [];
        if (art) {
          used.add(art.id);
          const u = art.facts?.unite?.[0] as string | undefined;
          if (u) {
            const map: Record<string, string> = { 'm²': 'm²', m2: 'm²', ml: 'ml', 'm.l.': 'ml', 'mètre linéaire': 'ml', m3: 'm³', 'm³': 'm³', unité: 'u', forfait: 'ft', kg: 'kg', tonne: 't' };
            const cctpUnit = map[u.toLowerCase()];
            if (cctpUnit && l.unit_code && unitFamily(cctpUnit) !== unitFamily(l.unit_code)) issues.push(`Unité CCTP « ${u} » ≠ unité DPGF « ${l.unit_raw} »`);
          }
          if (art.facts?.exclusions?.length) issues.push('Le CCTP mentionne des exclusions pour cet article : à vérifier.');
        }
        await tx.query(`UPDATE dpgf_line SET cctp_article_id=$2, alerts = CASE WHEN $2::uuid IS NULL THEN array_append(array_remove(alerts,'sans_cctp'),'sans_cctp') ELSE array_remove(alerts,'sans_cctp') END WHERE id=$1`, [l.id, art?.id ?? null]);
        report.push({ line: `${l.code} ${l.designation}`.trim(), article: art ? `${art.number} ${art.title} (p.${art.page})` : null, method: art ? method : 'aucun', issues });
      }
      // Articles décrivant des prestations sans ligne DPGF : risque d'oubli
      const orphans = arts.filter((a) => !used.has(a.id) && a.body.length > 80 && !arts.some((b) => b.id !== a.id && b.number.startsWith(a.number + '.')))
        .map((a) => ({ article: `${a.number} ${a.title}`, page: a.page }));
      return { linked: report.filter((r) => r.article).length, unlinked: report.filter((r) => !r.article).map((r) => r.line), orphans, issues: report.filter((r) => r.issues.length) };
    });
  });

  /** Conversion en devis : lignes validées, lots = titres du DPGF, déboursés conservés. */
  app.post('/:id/to-quote', { preHandler: app.requirePerm('tenders.write', 'quotes.write', 'prices.cost.read') }, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ client_id: uuid, title: z.string().trim().min(2).max(300), only_validated: z.boolean().default(true) }).parse(req.body);
    return withTx(db, async (tx) => {
      const imp = (await tx.query('SELECT * FROM dpgf_import WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!imp) throw new HttpError(404, 'Import introuvable.');
      const lines = (await tx.query('SELECT * FROM dpgf_line WHERE import_id=$1 ORDER BY sort', [id])).rows;
      const items = lines.filter((l) => l.kind === 'item' && (!b.only_validated || l.validated));
      if (!items.length) throw new HttpError(400, 'Aucune ligne validée à reprendre.');
      const s = (await tx.query('SELECT * FROM company_settings WHERE id=1')).rows[0];
      const number = await nextDocumentNumber(tx, 'devis');
      const q = (await tx.query(`INSERT INTO quote(number, client_id, title, template, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [number, b.client_id, b.title, imp.template, req.user!.id])).rows[0];
      const v = (await tx.query(`INSERT INTO quote_version(quote_id, version, validity_days, intro_text, payment_terms, deposit_pct, created_by) VALUES ($1,1,$2,$3,$4,0,$5) RETURNING id`,
        [q.id, s.quote_validity_days, s[`quote_intro_${imp.template}`] ?? '', s.payment_terms, req.user!.id])).rows[0];
      const keep = new Set(items.map((l) => l.id));
      const qLines = lines.filter((l) => l.kind === 'section' || keep.has(l.id)).map((l) => l.kind === 'section'
        ? { line_type: 'section', level: l.level, code: l.code, designation: l.designation }
        : { line_type: 'item', level: 1, code: l.code, designation: l.designation, unit_code: l.unit_code, quantity: l.quantity ?? '0', unit_price: l.unit_price, vat_rate: s.default_vat_rate,
            price_item_id: l.price_item_id, unit_cost: l.unit_cost, cost_by_kind: l.cost_by_kind, hours_per_unit: l.hours_per_unit, discount_pct: '0', is_option: false });
      // supprime les titres sans ligne
      const cleaned = qLines.filter((l, i) => l.line_type !== 'section' || qLines.slice(i + 1).find((x) => x.line_type === 'item' || (x.line_type === 'section' && (x.level ?? 1) <= (l.level ?? 1)))?.line_type === 'item');
      await saveDraft(tx, q.id, v.id, versionSchema.parse({ doc_date: new Date().toISOString().slice(0, 10), validity_days: s.quote_validity_days, intro_text: s[`quote_intro_${imp.template}`] ?? '',
        payment_terms: s.payment_terms, lines: cleaned }), true);
      await tx.query('UPDATE dpgf_import SET quote_id=$2 WHERE id=$1', [id, q.id]);
      if (imp.tender_id) await tx.query(`UPDATE tender SET quote_id=$2, client_id=COALESCE(client_id, $3) WHERE id=$1`, [imp.tender_id, q.id, b.client_id]);
      await audit(tx, { userId: req.user!.id, action: 'dpgf.to_quote', entity: 'dpgf_import', entityId: id, details: { quote: number }, ip: req.ip });
      return { quote_id: q.id, number };
    });
  });
};
export default routes;
