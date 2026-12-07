import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTx, type Tx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { itemSchema, saveItem, loadComponents, loadItemInput, stripCosts, type ItemInput } from '../prices.js';
import { readTabular, writeXlsx, type Row } from '../excel.js';
import { COMPONENT_KINDS, type ComponentKind } from '../../../shared/pricing.js';

const SORTS: Record<string, string> = {
  code: 'upper(i.code)', designation: 'lower(i.designation)', trade: 't.sort', prix: 'i.calc_prix_vente',
  debourse: 'i.calc_debourse_sec', marge: 'i.calc_taux_marque', maj: 'i.updated_at',
};

export async function readUpload(req: FastifyRequest, maxMb: number): Promise<{ buffer: Buffer; filename: string }> {
  const file = await req.file();
  if (!file) throw new HttpError(400, 'Aucun fichier reçu.');
  const buffer = await file.toBuffer();
  if (file.file.truncated || buffer.length > maxMb * 1024 * 1024) throw new HttpError(400, 'Fichier trop volumineux.');
  return { buffer, filename: file.filename };
}

// ---- Correspondances des libellés saisis dans Excel ----
const KIND_ALIASES: Record<string, ComponentKind> = {
  materiau: 'materiau', materiaux: 'materiau', fourniture: 'materiau', fournitures: 'materiau', mat: 'materiau',
  main_oeuvre: 'main_oeuvre', main_d_oeuvre: 'main_oeuvre', mo: 'main_oeuvre', pose: 'main_oeuvre',
  materiel: 'materiel', location: 'materiel', transport: 'transport', evacuation: 'evacuation', dechets: 'evacuation',
  sous_traitance: 'sous_traitance', st: 'sous_traitance',
};
const RELIABILITY: Record<string, string> = { verifie: 'verifie', estimation: 'estimation', a_valider: 'a_valider', '': 'a_valider' };
const key = (s = '') => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const ITEM_COLUMNS = [
  { header: 'Code', key: 'code', width: 14 }, { header: 'Corps d\'état', key: 'corps_etat', width: 10, note: 'Code : INST, DEMO, GO, BA, CLOI, ETAN, CARR, PEIN, PLOM, ELEC, MENU, SOLS, NETT, ETUD' },
  { header: 'Famille', key: 'famille' }, { header: 'Désignation', key: 'designation', width: 50 }, { header: 'Unité', key: 'unite', width: 8 },
  { header: 'Description', key: 'description', width: 40 }, { header: 'Observations', key: 'observations', width: 30 },
  { header: 'Méthode', key: 'methode', width: 12, note: 'marge, coefficient ou prix_cible' },
  { header: 'Frais chantier %', key: 'frais_chantier', num: true, note: 'Vide = valeur par défaut' }, { header: 'Frais généraux %', key: 'frais_generaux', num: true, note: 'Vide = valeur par défaut' },
  { header: 'Marge %', key: 'marge', num: true, note: 'Taux de marque (sur prix de vente). Vide = valeur par défaut' },
  { header: 'Coefficient', key: 'coefficient', num: true }, { header: 'Prix cible HT', key: 'prix_cible', num: true }, { header: 'Prix marché public HT', key: 'prix_marche_public', num: true },
  { header: 'Source', key: 'source', width: 24 }, { header: 'Fiabilité', key: 'fiabilite', note: 'verifie, estimation ou a_valider' },
  { header: 'Date prix', key: 'date_prix', note: 'AAAA-MM-JJ' }, { header: 'Zone', key: 'zone' },
  { header: 'Déboursé sec HT (calculé)', key: 'calc_ds', num: true, note: 'Information : ignoré à l\'import' },
  { header: 'Prix de vente HT (calculé)', key: 'calc_pv', num: true, note: 'Information : ignoré à l\'import' },
];
const COMP_COLUMNS = [
  { header: 'Code ouvrage', key: 'code_ouvrage', width: 14 }, { header: 'Type', key: 'type', note: 'materiau, main_oeuvre, materiel, transport, evacuation, sous_traitance' },
  { header: 'Désignation', key: 'designation', width: 40 }, { header: 'Unité', key: 'unite', width: 8 },
  { header: 'Quantité', key: 'quantite', num: true, note: 'Consommation par unité d\'ouvrage (heures pour la main-d\'œuvre)' },
  { header: 'Perte %', key: 'perte', num: true }, { header: 'Prix unitaire HT', key: 'prix_unitaire_ht', num: true, note: 'Main-d\'œuvre : vide = taux horaire par défaut' },
  { header: 'Fournisseur', key: 'fournisseur', width: 20 }, { header: 'Réf. fournisseur', key: 'ref_fournisseur' },
];

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const canCost = (req: FastifyRequest) => req.perms.has('prices.cost.read');

  app.get('/', { preHandler: app.requirePerm('prices.read') }, async (req) => {
    const q = z.object({
      q: z.string().max(100).optional(), trade: z.string().max(10).optional(), reliability: z.enum(['verifie', 'estimation', 'a_valider']).optional(),
      alert: z.enum(['vente_a_perte', 'marge_faible', 'sans_cout', 'composant_sans_prix']).optional(),
      archived: z.enum(['0', '1']).default('0'), sort: z.string().default('code'), dir: z.enum(['asc', 'desc']).default('asc'),
      page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(500).default(50),
    }).parse(req.query);
    const where = ['i.is_archived = $1'];
    const p: unknown[] = [q.archived === '1'];
    if (q.q) { p.push(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(i.code ILIKE $${p.length} OR i.designation ILIKE $${p.length} OR i.family ILIKE $${p.length})`); }
    if (q.trade) { p.push(q.trade); where.push(`i.trade_code = $${p.length}`); }
    if (q.reliability) { p.push(q.reliability); where.push(`i.reliability = $${p.length}`); }
    if (q.alert && canCost(req)) { p.push(q.alert); where.push(`$${p.length} = ANY(i.calc_alerts)`); }
    const sortCol = SORTS[q.sort] ?? SORTS.code;
    if (!canCost(req) && ['debourse', 'marge'].includes(q.sort)) throw new HttpError(403, 'Tri non autorisé.');
    const w = where.join(' AND ');
    const total = (await db.query(`SELECT count(*) AS n FROM price_item i WHERE ${w}`, p)).rows[0].n;
    p.push(q.pageSize, (q.page - 1) * q.pageSize);
    const { rows } = await db.query(
      `SELECT i.id, i.code, i.trade_code, t.label AS trade_label, i.family, i.designation, i.unit_code, i.reliability, i.source, i.price_date, i.zone,
              i.calc_debourse_sec, i.calc_prix_revient, i.calc_prix_vente, i.calc_taux_marque, i.calc_alerts, i.public_price_ht, i.updated_at
         FROM price_item i JOIN trade t ON t.code = i.trade_code
        WHERE ${w} ORDER BY ${sortCol} ${q.dir} NULLS LAST, upper(i.code) LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    return { total, page: q.page, pageSize: q.pageSize, rows: rows.map((r) => stripCosts(r, canCost(req))) };
  });

  app.get('/:id', { preHandler: app.requirePerm('prices.read') }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query(`SELECT i.*, t.label AS trade_label FROM price_item i JOIN trade t ON t.code=i.trade_code WHERE i.id=$1`, [id]);
    if (!rows[0]) throw new HttpError(404, 'Ouvrage introuvable.');
    const item = { ...rows[0], components: await loadComponents(db, id) } as Record<string, unknown>;
    if (canCost(req)) {
      item.history = (await db.query(
        `SELECT h.at, h.reason, h.debourse_sec, h.prix_revient, h.prix_vente, u.full_name AS user_name
           FROM price_history h LEFT JOIN app_user u ON u.id=h.user_id WHERE h.item_id=$1 ORDER BY h.at DESC, h.id DESC LIMIT 50`, [id])).rows;
    }
    return stripCosts(item, canCost(req));
  });

  const writeGuard = { preHandler: app.requirePerm('prices.write', 'prices.cost.read') };

  app.post('/', writeGuard, async (req) => {
    const input = itemSchema.parse(req.body);
    const r = await withTx(db, async (tx) => {
      const res = await saveItem(tx, input, req.user!.id);
      await audit(tx, { userId: req.user!.id, action: 'price.create', entity: 'price_item', entityId: res.id, details: { code: input.code }, ip: req.ip });
      return res;
    });
    return { id: r.id, result: r.result };
  });

  app.put('/:id', writeGuard, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = itemSchema.parse(req.body);
    const r = await withTx(db, async (tx) => {
      const res = await saveItem(tx, input, req.user!.id, { id });
      await audit(tx, { userId: req.user!.id, action: 'price.update', entity: 'price_item', entityId: id, details: { code: input.code, prix_modifie: res.priceChanged }, ip: req.ip });
      return res;
    });
    return { id, result: r.result };
  });

  app.post('/:id/duplicate', writeGuard, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return withTx(db, async (tx) => {
      const src = await loadItemInput(tx, id);
      if (!src) throw new HttpError(404, 'Ouvrage introuvable.');
      let code = '';
      for (let n = 2; n < 1000; n++) {
        code = `${src.code.slice(0, 26)}-${n}`;
        if (!(await tx.query('SELECT 1 FROM price_item WHERE upper(code)=upper($1)', [code])).rowCount) break;
      }
      const res = await saveItem(tx, { ...src, code, designation: `${src.designation} (copie)` }, req.user!.id, { reason: 'creation' });
      await audit(tx, { userId: req.user!.id, action: 'price.duplicate', entity: 'price_item', entityId: res.id, details: { source: src.code, code }, ip: req.ip });
      return { id: res.id, code };
    });
  });

  // ---- Modifications en masse ----
  app.post('/bulk', writeGuard, async (req) => {
    const b = z.object({
      ids: z.array(z.string().uuid()).min(1).max(5000),
      action: z.enum(['adjust_material_pct', 'set_margin', 'set_reliability', 'archive', 'unarchive']),
      value: z.union([z.string(), z.number()]).optional(),
    }).parse(req.body);
    return withTx(db, async (tx) => {
      let n = 0;
      if (b.action === 'archive' || b.action === 'unarchive') {
        n = (await tx.query('UPDATE price_item SET is_archived=$2, updated_at=now(), updated_by=$3 WHERE id = ANY($1)', [b.ids, b.action === 'archive', req.user!.id])).rowCount ?? 0;
      } else {
        for (const id of b.ids) {
          const input = await loadItemInput(tx, id);
          if (!input) continue;
          if (b.action === 'adjust_material_pct') {
            const pct = z.coerce.number().min(-90).max(500).parse(String(b.value ?? '').replace(',', '.'));
            input.components = input.components.map((c) => c.kind === 'materiau' && c.unit_cost !== null
              ? { ...c, unit_cost: (Math.round(Number(c.unit_cost) * (1 + pct / 100) * 10000) / 10000).toString() } : c);
          } else if (b.action === 'set_margin') {
            const m = z.coerce.number().min(0).max(99.999).parse(String(b.value ?? '').replace(',', '.'));
            input.margin_pct = String(m);
          } else {
            input.reliability = z.enum(['verifie', 'estimation', 'a_valider']).parse(b.value);
          }
          await saveItem(tx, input, req.user!.id, { id, reason: 'masse' });
          n++;
        }
      }
      await audit(tx, { userId: req.user!.id, action: 'price.bulk', details: { action: b.action, value: b.value, nb: n }, ip: req.ip });
      return { updated: n };
    });
  });

  // ---- Export / import Excel ----
  async function exportRows(ids?: string[]) {
    const items = (await db.query(`SELECT * FROM price_item WHERE NOT is_archived ${ids ? 'AND id = ANY($1)' : ''} ORDER BY trade_code, upper(code)`, ids ? [ids] : [])).rows;
    const comps = (await db.query(
      `SELECT i.code, c.* , s.name AS supplier_name FROM price_component c JOIN price_item i ON i.id=c.item_id LEFT JOIN supplier s ON s.id=c.supplier_id
        WHERE NOT i.is_archived ORDER BY upper(i.code), c.sort`)).rows;
    return {
      items: items.map((i) => ({
        code: i.code, corps_etat: i.trade_code, famille: i.family, designation: i.designation, unite: i.unit_code, description: i.description,
        observations: i.observations, methode: i.pricing_method, frais_chantier: i.site_costs_pct, frais_generaux: i.overhead_pct, marge: i.margin_pct,
        coefficient: i.coefficient, prix_cible: i.target_price, prix_marche_public: i.public_price_ht, source: i.source, fiabilite: i.reliability,
        date_prix: i.price_date ?? '', zone: i.zone, calc_ds: i.calc_debourse_sec, calc_pv: i.calc_prix_vente,
      })),
      comps: comps.map((c) => ({
        code_ouvrage: c.code, type: c.kind, designation: c.designation, unite: c.unit_code ?? '', quantite: c.quantity, perte: c.waste_pct,
        prix_unitaire_ht: c.unit_cost, fournisseur: c.supplier_name ?? '', ref_fournisseur: c.supplier_ref,
      })),
    };
  }

  app.get('/export.xlsx', { preHandler: app.requirePerm('prices.read', 'prices.cost.read') }, async (req, reply) => {
    const { items, comps } = await exportRows();
    const buf = await writeXlsx([{ name: 'Ouvrages', columns: ITEM_COLUMNS, rows: items }, { name: 'Composants', columns: COMP_COLUMNS, rows: comps }]);
    await audit(db, { userId: req.user!.id, action: 'price.export', details: { nb: items.length }, ip: req.ip });
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="bibliotheque-prix-nivard-${new Date().toISOString().slice(0, 10)}.xlsx"`).send(buf);
  });

  app.get('/modele-import.xlsx', { preHandler: app.requirePerm('prices.read') }, async (_req, reply) => {
    const buf = await writeXlsx([
      { name: 'Ouvrages', columns: ITEM_COLUMNS, rows: [{ code: 'EXEMPLE-01', corps_etat: 'PEIN', famille: 'Murs', designation: 'Exemple : peinture acrylique 2 couches sur plâtre', unite: 'm²', methode: 'marge', source: 'Exemple à supprimer', fiabilite: 'a_valider' }] },
      { name: 'Composants', columns: COMP_COLUMNS, rows: [
        { code_ouvrage: 'EXEMPLE-01', type: 'materiau', designation: 'Peinture acrylique (rendement 10 m²/l, 2 couches)', unite: 'l', quantite: '0.2', perte: '5', prix_unitaire_ht: '' },
        { code_ouvrage: 'EXEMPLE-01', type: 'main_oeuvre', designation: 'Peintre', unite: 'h', quantite: '0.25', perte: '0', prix_unitaire_ht: '' },
      ] },
    ]);
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', 'attachment; filename="modele-import-bibliotheque.xlsx"').send(buf);
  });

  /**
   * Import : tout ou rien. Chaque ligne est validée et calculée dans une transaction ;
   * en simulation (dryRun=1) ou en cas d'erreur, rien n'est enregistré.
   * Ouvrage existant (même code) → mis à jour ; ses composants sont remplacés
   * seulement si l'onglet « Composants » est présent.
   */
  app.post('/import', writeGuard, async (req) => {
    const { dryRun } = z.object({ dryRun: z.enum(['0', '1']).default('1') }).parse(req.query);
    const { buffer, filename } = await readUpload(req, cfg.MAX_UPLOAD_MB);
    const sheets = await readTabular(buffer, filename);
    const itemRows = sheets.ouvrages ?? sheets.csv ?? Object.values(sheets)[0] ?? [];
    const compRows = sheets.composants;
    if (!itemRows.length) throw new HttpError(400, 'Aucune ligne trouvée (onglet « Ouvrages » attendu, voir le modèle d\'import).');
    if (itemRows.length > 10000) throw new HttpError(400, 'Trop de lignes (10 000 maximum par import).');
    const byCode = new Map<string, Row[]>();
    for (const c of compRows ?? []) {
      const k = (c.code_ouvrage ?? '').toUpperCase();
      byCode.set(k, [...(byCode.get(k) ?? []), c]);
    }
    const errors: { sheet: string; row: string; message: string }[] = [];
    let created = 0, updated = 0;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const supplierIds = new Map<string, string>();
      const supplierId = async (tx: Tx, name: string) => {
        if (!name) return null;
        const k = name.toLowerCase();
        if (!supplierIds.has(k)) {
          const r = await tx.query(`INSERT INTO supplier(name) VALUES ($1) ON CONFLICT (lower(name)) DO UPDATE SET name=supplier.name RETURNING id`, [name]);
          supplierIds.set(k, r.rows[0].id);
        }
        return supplierIds.get(k)!;
      };
      const seen = new Set<string>();
      for (const r of itemRows) {
        const g = (...k: string[]) => k.map((x) => r[x]).find((v) => v !== undefined && v !== '') ?? '';
        const code = g('code').trim().toUpperCase();
        if (seen.has(code)) { errors.push({ sheet: 'Ouvrages', row: r.__row, message: `Code ${code} en double dans le fichier.` }); continue; }
        seen.add(code);
        await client.query('SAVEPOINT ligne');
        try {
          const existing = (await client.query('SELECT id FROM price_item WHERE upper(code)=$1', [code])).rows[0];
          let components: ItemInput['components'] | undefined;
          if (compRows) {
            components = [];
            for (const c of byCode.get(code) ?? []) {
              const kind = KIND_ALIASES[key(c.type)];
              if (!kind || !COMPONENT_KINDS.includes(kind)) throw new HttpError(400, `Composants ligne ${c.__row} : type « ${c.type ?? ''} » inconnu`);
              components.push({
                kind, designation: c.designation ?? '', unit_code: c.unite || null, quantity: c.quantite || '0', waste_pct: c.perte || '0',
                unit_cost: c.prix_unitaire_ht || null, supplier_id: await supplierId(client, c.fournisseur ?? ''), supplier_ref: c.ref_fournisseur ?? '',
              } as ItemInput['components'][number]);
            }
          } else if (existing) {
            components = (await loadItemInput(client, existing.id))!.components;
          }
          const rel = RELIABILITY[key(g('fiabilite'))];
          if (rel === undefined) throw new HttpError(400, `Fiabilité « ${g('fiabilite')} » inconnue (verifie, estimation, a_valider)`);
          const input = itemSchema.parse({
            code, trade_code: g('corps_d_etat', 'corps_etat', 'lot').toUpperCase(), family: g('famille'), designation: g('designation'), unit_code: g('unite'),
            description: g('description'), observations: g('observations'), pricing_method: key(g('methode')) || 'marge',
            site_costs_pct: g('frais_chantier') || null, overhead_pct: g('frais_generaux') || null, margin_pct: g('marge') || null,
            coefficient: g('coefficient') || null, target_price: g('prix_cible_ht', 'prix_cible') || null, public_price_ht: g('prix_marche_public_ht', 'prix_marche_public') || null,
            source: g('source'), reliability: rel, price_date: g('date_prix') || null, zone: g('zone'), components: components ?? [],
          });
          await saveItem(client, input, req.user!.id, { id: existing?.id, reason: 'import' });
          if (existing) updated++; else created++;
          await client.query('RELEASE SAVEPOINT ligne');
        } catch (e) {
          await client.query('ROLLBACK TO SAVEPOINT ligne');
          const msg = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.') || 'ligne'} : ${i.message}`).join(' ; ') : (e as Error).message;
          errors.push({ sheet: 'Ouvrages', row: r.__row, message: `${code || '(sans code)'} — ${msg}` });
        }
      }
      for (const [c, rows] of byCode) if (!seen.has(c)) errors.push({ sheet: 'Composants', row: rows[0].__row, message: `Code ouvrage ${c} absent de l'onglet Ouvrages.` });
      const commit = dryRun === '0' && errors.length === 0;
      if (commit) await audit(client, { userId: req.user!.id, action: 'price.import', details: { fichier: filename, crees: created, modifies: updated }, ip: req.ip });
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return { dryRun: dryRun === '1', committed: commit, created, updated, errors: errors.slice(0, 500), errorCount: errors.length };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });
};
export default routes;
