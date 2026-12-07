import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { numField } from '../prices.js';
import { runConnector, type Fetcher } from '../tenderwatch.js';
import { encryptSecret } from '../secrets.js';
import { loadCompany } from '../pdf/base.js';
import { buildChecklist } from '../docs.js';
import { memoireDocx, memoirePdf, buildSections, type MemoireInput } from '../memoire.js';

const uuid = z.string().uuid();
const arr = z.array(z.string().trim().max(100)).max(200).default([]);

/** Veille AO, profils de veille, connecteurs, profil entreprise et références, mémoire technique. */
export function watchRoutes(fetcher: Fetcher): FastifyPluginAsync {
  return async (app) => {
    const { db, cfg } = app;
    const read = { preHandler: app.requirePerm('tenders.read') };
    const write = { preHandler: app.requirePerm('tenders.write') };

    // ---------- Annonces ----------
    app.get('/notices', read, async (req) => {
      const q = z.object({ status: z.enum(['nouveau', 'vu', 'ignore', 'converti']).optional(), min_score: z.coerce.number().int().min(0).max(100).optional(), q: z.string().max(100).optional() }).parse(req.query);
      // Une ligne par groupe (republications regroupées) : la plus récente, avec le nombre de versions
      return (await db.query(`SELECT DISTINCT ON (n.group_id) n.*, (SELECT count(*) FROM tender_notice x WHERE x.group_id=n.group_id) AS duplicates
        FROM tender_notice n WHERE ($1::text IS NULL OR n.status=$1) AND ($2::int IS NULL OR n.score >= $2) AND ($3::text IS NULL OR n.title ILIKE '%'||$3||'%' OR n.buyer ILIKE '%'||$3||'%')
          AND (n.deadline IS NULL OR n.deadline > now() - interval '1 day')
        ORDER BY n.group_id, n.publication_date DESC NULLS LAST`, [q.status ?? null, q.min_score ?? null, q.q ?? null])).rows
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    });
    app.get('/notices/:id', read, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const n = (await db.query('SELECT * FROM tender_notice WHERE id=$1', [id])).rows[0];
      if (!n) throw new HttpError(404, 'Annonce introuvable.');
      const group = (await db.query('SELECT id, source, source_id, title, publication_date, deadline, notice_kind, url FROM tender_notice WHERE group_id=$1 ORDER BY publication_date', [n.group_id])).rows;
      return { ...n, group };
    });
    app.patch('/notices/:id', write, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { status } = z.object({ status: z.enum(['nouveau', 'vu', 'ignore']) }).parse(req.body);
      await db.query('UPDATE tender_notice SET status=$2 WHERE group_id=(SELECT group_id FROM tender_notice WHERE id=$1)', [id, status]);
      return { ok: true };
    });
    /** Annonce → dossier d'appel d'offres « À étudier » */
    app.post('/notices/:id/to-tender', write, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      return withTx(db, async (tx) => {
        const n = (await tx.query('SELECT * FROM tender_notice WHERE id=$1 FOR UPDATE', [id])).rows[0];
        if (!n) throw new HttpError(404, 'Annonce introuvable.');
        if (n.tender_id) return { tender_id: n.tender_id };
        const t = (await tx.query(`INSERT INTO tender(title, reference, buyer, buyer_type, source, url, department, publication_date, deadline, amount_estimated, score, score_details, notice_id, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [n.title, n.source_id, n.buyer, n.buyer_type, n.source, n.url, n.departments[0] ?? '', n.publication_date, n.deadline, n.amount, n.score, JSON.stringify(n.score_details), n.id, req.user!.id])).rows[0];
        await tx.query(`UPDATE tender_notice SET status='converti', tender_id=$2 WHERE group_id=$1`, [n.group_id, t.id]);
        await audit(tx, { userId: req.user!.id, action: 'tender.from_notice', entity: 'tender', entityId: t.id, details: { source: n.source, id: n.source_id }, ip: req.ip });
        return { tender_id: t.id };
      });
    });

    // ---------- Profils de veille ----------
    const watchSchema = z.object({ name: z.string().trim().min(2).max(150), keywords: arr, exclude_words: arr, departments: z.array(z.string().regex(/^(\d{2,3}|2A|2B)$/, 'Département invalide')).max(110).default([]),
      cpv: z.array(z.string().regex(/^\d{5,8}/, 'Code CPV invalide')).max(100).default([]), min_amount: numField({ min: 0 }), max_amount: numField({ min: 0 }),
      market_scope: z.enum(['public', 'prive', 'tous']).default('public'), buyer_types: arr, active: z.boolean().default(true) });
    app.get('/watches', read, async () => (await db.query('SELECT * FROM tender_watch ORDER BY created_at')).rows);
    app.post('/watches', write, async (req) => {
      const b = watchSchema.parse(req.body);
      return (await db.query(`INSERT INTO tender_watch(name, keywords, exclude_words, departments, cpv, min_amount, max_amount, market_scope, buyer_types, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [b.name, b.keywords, b.exclude_words, b.departments, b.cpv, b.min_amount, b.max_amount, b.market_scope, b.buyer_types, b.active])).rows[0];
    });
    app.put('/watches/:id', write, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const b = watchSchema.parse(req.body);
      const r = (await db.query(`UPDATE tender_watch SET name=$2, keywords=$3, exclude_words=$4, departments=$5, cpv=$6, min_amount=$7, max_amount=$8, market_scope=$9, buyer_types=$10, active=$11 WHERE id=$1 RETURNING *`,
        [id, b.name, b.keywords, b.exclude_words, b.departments, b.cpv, b.min_amount, b.max_amount, b.market_scope, b.buyer_types, b.active])).rows[0];
      if (!r) throw new HttpError(404, 'Profil introuvable.');
      return r;
    });

    // ---------- Connecteurs ----------
    app.get('/connectors', read, async () => (await db.query(`SELECT code, kind, label, access_mode, status, enabled, config, last_run_at, last_error, last_result, notes, secret_enc IS NOT NULL AS has_secret FROM connector ORDER BY kind, label`)).rows);
    app.post('/connectors/:code/run', write, async (req) => {
      const { code } = z.object({ code: z.string().max(40) }).parse(req.params);
      const c = (await db.query('SELECT enabled FROM connector WHERE code=$1', [code])).rows[0];
      if (!c) throw new HttpError(404, 'Connecteur inconnu.');
      if (!c.enabled) throw new HttpError(409, 'Connecteur désactivé.');
      const r = await runConnector(db, code, fetcher);
      await audit(db, { userId: req.user!.id, action: 'connector.run', details: { code, status: r.status }, ip: req.ip });
      return r;
    });
    app.patch('/connectors/:code', { preHandler: app.requirePerm('settings.write') }, async (req) => {
      const { code } = z.object({ code: z.string().max(40) }).parse(req.params);
      const b = z.object({ enabled: z.boolean().optional(), days_back: z.coerce.number().int().min(1).max(60).optional(), username: z.string().max(200).optional(), password: z.string().max(200).optional() }).parse(req.body);
      const c = (await db.query('SELECT * FROM connector WHERE code=$1', [code])).rows[0];
      if (!c) throw new HttpError(404, 'Connecteur inconnu.');
      if (b.enabled !== undefined) await db.query('UPDATE connector SET enabled=$2 WHERE code=$1', [code, b.enabled]);
      if (b.days_back !== undefined) await db.query(`UPDATE connector SET config = config || jsonb_build_object('days_back', $2::int) WHERE code=$1`, [code, b.days_back]);
      if (b.username !== undefined || b.password !== undefined) {
        await db.query('UPDATE connector SET secret_enc=$2 WHERE code=$1', [code, encryptSecret(JSON.stringify({ username: b.username ?? '', password: b.password ?? '' }))]);
      }
      await audit(db, { userId: req.user!.id, action: 'connector.update', details: { code, enabled: b.enabled, identifiants: b.username !== undefined ? 'modifiés' : undefined }, ip: req.ip });
      return { ok: true };
    });

    // ---------- Profil entreprise et références ----------
    const PROFILE_COLS = ['presentation', 'workforce', 'human_means', 'equipment', 'qualifications', 'certifications', 'methodology', 'site_organisation', 'safety', 'cleanliness_waste', 'self_checks', 'interfaces', 'doe_reception'] as const;
    app.get('/profile', read, async () => (await db.query('SELECT * FROM company_profile WHERE id=1')).rows[0]);
    app.put('/profile', { preHandler: app.requirePerm('settings.write') }, async (req) => {
      const b = z.object(Object.fromEntries(PROFILE_COLS.map((k) => [k, z.string().max(20000).default('')]))).parse(req.body) as Record<string, string>;
      await db.query(`UPDATE company_profile SET ${PROFILE_COLS.map((k, i) => `${k}=$${i + 1}`).join(', ')}, updated_at=now(), updated_by=$${PROFILE_COLS.length + 1} WHERE id=1`, [...PROFILE_COLS.map((k) => b[k]), req.user!.id]);
      await audit(db, { userId: req.user!.id, action: 'profile.update', ip: req.ip });
      return { ok: true };
    });
    const refSchema = z.object({ title: z.string().trim().min(2).max(300), client: z.string().trim().max(200).default(''), location: z.string().trim().max(200).default(''),
      year: z.coerce.number().int().min(1990).max(2100).nullable().optional(), amount_ht: numField({ min: 0 }), trades: z.array(z.string().max(10)).max(20).default([]),
      description: z.string().max(3000).default(''), validated: z.boolean().default(false) });
    app.get('/references', read, async () => (await db.query('SELECT * FROM company_reference ORDER BY year DESC NULLS LAST, created_at DESC')).rows);
    app.post('/references', { preHandler: app.requirePerm('settings.write') }, async (req) => {
      const b = refSchema.parse(req.body);
      return (await db.query('INSERT INTO company_reference(title, client, location, year, amount_ht, trades, description, validated) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        [b.title, b.client, b.location, b.year ?? null, b.amount_ht, b.trades, b.description, b.validated])).rows[0];
    });
    app.put('/references/:id', { preHandler: app.requirePerm('settings.write') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const b = refSchema.parse(req.body);
      return (await db.query('UPDATE company_reference SET title=$2, client=$3, location=$4, year=$5, amount_ht=$6, trades=$7, description=$8, validated=$9 WHERE id=$1 RETURNING *',
        [id, b.title, b.client, b.location, b.year ?? null, b.amount_ht, b.trades, b.description, b.validated])).rows[0];
    });
    app.delete('/references/:id', { preHandler: app.requirePerm('settings.write') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      await db.query('DELETE FROM company_reference WHERE id=$1', [id]);
      return { ok: true };
    });

    // ---------- Mémoire technique ----------
    async function memoireInput(tenderId: string, specific: string): Promise<MemoireInput> {
      const tender = (await db.query('SELECT * FROM tender WHERE id=$1', [tenderId])).rows[0];
      if (!tender) throw new HttpError(404, 'Appel d\'offres introuvable.');
      const { company } = await loadCompany(db, cfg.STORAGE_DIR);
      const profile = (await db.query('SELECT * FROM company_profile WHERE id=1')).rows[0];
      const references = (await db.query('SELECT * FROM company_reference WHERE validated ORDER BY year DESC NULLS LAST LIMIT 12')).rows;
      const docs = (await db.query(`SELECT d.id, d.doc_type, d.analysis FROM tender_document d WHERE tender_id=$1`, [tenderId])).rows;
      const analysis = docs.find((d) => d.analysis)?.analysis ?? null;
      const constraints: { text: string; source: string }[] = [];
      for (const c of analysis?.constraints ?? []) constraints.push({ text: c.value, source: `RC p.${c.page}` });
      const arts = (await db.query(`SELECT a.number, a.page, a.facts FROM cctp_article a JOIN tender_document d ON d.id=a.document_id WHERE d.tender_id=$1`, [tenderId])).rows;
      for (const a of arts) for (const s of (a.facts?.contraintes ?? []).slice(0, 2)) if (constraints.length < 15) constraints.push({ text: s, source: `CCTP art. ${a.number}, p.${a.page}` });
      return { company, profile, references, tender, analysis, constraints, checklist: buildChecklist(analysis), specific };
    }
    app.post('/tenders/:id/memoire', write, async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const b = z.object({ format: z.enum(['docx', 'pdf', 'apercu']).default('docx'), specific: z.string().max(10000).default('') }).parse(req.body ?? {});
      const input = await memoireInput(id, b.specific);
      if (b.format === 'apercu') { const s = buildSections(input); return { missing: s.missing, sections: s.sections.map((x) => ({ title: x.title, filled: !!x.body })) }; }
      await audit(db, { userId: req.user!.id, action: 'tender.memoire', entity: 'tender', entityId: id, details: { format: b.format }, ip: req.ip });
      if (b.format === 'pdf') return reply.type('application/pdf').header('Content-Disposition', 'attachment; filename="memoire-technique.pdf"').send(await memoirePdf(input));
      return reply.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').header('Content-Disposition', 'attachment; filename="memoire-technique.docx"').send(await memoireDocx(input));
    });
  };
}
