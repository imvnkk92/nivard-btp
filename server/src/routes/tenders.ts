import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { numField } from '../prices.js';
import { storeFile, readStoredFile, UploadError } from '../files.js';
import { extractPages, splitCctp, analyzeConsultation, buildChecklist } from '../docs.js';

const uuid = z.string().uuid();
export const TENDER_STATUSES = ['a_etudier', 'a_chiffrer', 'abandonne', 'en_preparation', 'depose', 'gagne', 'perdu'] as const;
const optDay = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional().transform((v) => v || null);

export const tenderSchema = z.object({
  title: z.string().trim().min(2, 'Objet obligatoire').max(500), reference: z.string().trim().max(100).default(''), buyer: z.string().trim().max(300).default(''),
  buyer_type: z.string().trim().max(50).default(''), source: z.string().trim().max(50).default('manuel'), url: z.union([z.literal(''), z.string().trim().url('Lien invalide').max(1000)]).default(''),
  location: z.string().trim().max(200).default(''), department: z.string().trim().max(3).default(''), publication_date: optDay,
  deadline: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/), z.literal(''), z.null()]).optional().transform((v) => v || null),
  visit_info: z.string().trim().max(500).default(''), amount_estimated: numField({ min: 0 }), notes: z.string().max(10000).default(''),
  client_id: uuid.nullable().optional().transform((v) => v ?? null),
});
const COLS = ['title', 'reference', 'buyer', 'buyer_type', 'source', 'url', 'location', 'department', 'publication_date', 'deadline', 'visit_info', 'amount_estimated', 'notes', 'client_id'] as const;

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('tenders.read') };
  const write = { preHandler: app.requirePerm('tenders.write') };

  app.get('/', read, async (req) => {
    const q = z.object({ status: z.enum(TENDER_STATUSES).optional(), q: z.string().max(100).optional() }).parse(req.query);
    return (await db.query(`SELECT t.*, (SELECT count(*) FROM tender_document d WHERE d.tender_id=t.id) AS documents,
        (t.deadline < now() AND t.status IN ('a_etudier','a_chiffrer','en_preparation')) AS deadline_passed
      FROM tender t WHERE ($1::text IS NULL OR t.status=$1) AND ($2::text IS NULL OR t.title ILIKE '%'||$2||'%' OR t.buyer ILIKE '%'||$2||'%' OR t.reference ILIKE '%'||$2||'%')
      ORDER BY t.status IN ('abandonne','perdu','gagne','depose'), t.deadline NULLS LAST LIMIT 500`, [q.status ?? null, q.q ?? null])).rows;
  });

  app.post('/', write, async (req) => {
    const b = tenderSchema.parse(req.body);
    const r = (await db.query(`INSERT INTO tender(${COLS.join(',')}, created_by) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(',')}, $${COLS.length + 1}) RETURNING *`, [...COLS.map((k) => b[k]), req.user!.id])).rows[0];
    await audit(db, { userId: req.user!.id, action: 'tender.create', entity: 'tender', entityId: r.id, details: { title: b.title }, ip: req.ip });
    return r;
  });

  app.get('/:id', read, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const t = (await db.query(`SELECT t.*, q.number AS quote_number, c.name AS client_name FROM tender t LEFT JOIN quote q ON q.id=t.quote_id LEFT JOIN client c ON c.id=t.client_id WHERE t.id=$1`, [id])).rows[0];
    if (!t) throw new HttpError(404, 'Appel d\'offres introuvable.');
    const docs = (await db.query(`SELECT d.id, d.doc_type, d.original_name, d.pages, d.text_status, d.analysis, d.created_at, (SELECT count(*) FROM cctp_article a WHERE a.document_id=d.id) AS articles
      FROM tender_document d WHERE tender_id=$1 ORDER BY created_at`, [id])).rows;
    const dpgf = (await db.query('SELECT id, original_name, status, created_at FROM dpgf_import WHERE tender_id=$1 ORDER BY created_at', [id])).rows;
    const rc = docs.find((d) => d.analysis && (d.doc_type === 'RC' || d.doc_type === 'CCAP'))?.analysis ?? null;
    const checklist = buildChecklist(rc).map((c) => ({ ...c, done: !!(t.checklist as Record<string, boolean>)[c.key] }));
    return { ...t, documents: docs, dpgf, checklist };
  });

  app.put('/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = tenderSchema.parse(req.body);
    const r = (await db.query(`UPDATE tender SET ${COLS.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...COLS.map((k) => b[k])])).rows[0];
    if (!r) throw new HttpError(404, 'Appel d\'offres introuvable.');
    return r;
  });

  /** Changement de statut. « Déposé » = déclaration de l'utilisateur après dépôt sur la plateforme (aucun dépôt automatique). */
  app.patch('/:id/status', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ status: z.enum(TENDER_STATUSES), result_notes: z.string().max(5000).optional(), confirm_submitted: z.boolean().optional() }).parse(req.body);
    const t = (await db.query('SELECT * FROM tender WHERE id=$1', [id])).rows[0];
    if (!t) throw new HttpError(404, 'Appel d\'offres introuvable.');
    if (b.status === 'depose' && b.confirm_submitted !== true) throw new HttpError(400, 'Confirmez que l\'offre a bien été déposée par vos soins sur la plateforme de l\'acheteur.');
    await db.query(`UPDATE tender SET status=$2, result_notes=COALESCE($3, result_notes), submitted_at=CASE WHEN $2='depose' THEN now() ELSE submitted_at END,
      submitted_by=CASE WHEN $2='depose' THEN $4::uuid ELSE submitted_by END, updated_at=now() WHERE id=$1`, [id, b.status, b.result_notes ?? null, req.user!.id]);
    await audit(db, { userId: req.user!.id, action: 'tender.status', entity: 'tender', entityId: id, details: { de: t.status, vers: b.status }, ip: req.ip });
    return { ok: true };
  });

  app.patch('/:id/checklist', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ key: z.string().max(200), done: z.boolean() }).parse(req.body);
    await db.query(`UPDATE tender SET checklist = checklist || jsonb_build_object($2::text, $3::boolean) WHERE id=$1`, [id, b.key, b.done]);
    return { ok: true };
  });

  // ---- Pièces du dossier : texte, articles CCTP, analyse RC/CCAP ----
  app.post('/:id/documents', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    if (!(await db.query('SELECT 1 FROM tender WHERE id=$1', [id])).rowCount) throw new HttpError(404, 'Appel d\'offres introuvable.');
    let buffer: Buffer | null = null, filename = '';
    const fields: Record<string, string> = {};
    for await (const part of req.parts()) {
      if (part.type === 'file') { buffer = await part.toBuffer(); filename = part.filename; if (part.file.truncated) throw new UploadError('Fichier trop volumineux.'); }
      else fields[part.fieldname] = String(part.value);
    }
    if (!buffer) throw new HttpError(400, 'Aucun fichier reçu.');
    const { doc_type } = z.object({ doc_type: z.enum(['RC', 'CCTP', 'CCAP', 'DPGF', 'BPU', 'DQE', 'AE', 'plan', 'autre']) }).parse(fields);
    const file = await storeFile(db, cfg.STORAGE_DIR, { buffer, originalName: filename, category: 'piece_jointe', userId: req.user!.id, maxBytes: cfg.MAX_UPLOAD_MB * 1024 * 1024 });
    const ex = ['RC', 'CCTP', 'CCAP', 'AE', 'autre', 'plan'].includes(doc_type) ? await extractPages(buffer, file.mime) : { pages: [], status: 'non_supporte' as const };
    return withTx(db, async (tx) => {
      const analysis = ex.status === 'ok' && (doc_type === 'RC' || doc_type === 'CCAP' || doc_type === 'AE') ? analyzeConsultation(ex.pages) : null;
      const d = (await tx.query(`INSERT INTO tender_document(tender_id, file_id, doc_type, original_name, pages, text_status, page_texts, analysis, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [id, file.id, doc_type, filename, ex.pages.length || null, ex.status, JSON.stringify(ex.pages), analysis ? JSON.stringify(analysis) : null, req.user!.id])).rows[0];
      let articles = 0;
      if (doc_type === 'CCTP' && ex.status === 'ok') {
        for (const [i, a] of splitCctp(ex.pages).entries()) {
          await tx.query('INSERT INTO cctp_article(document_id, number, title, body, page, sort, facts) VALUES ($1,$2,$3,$4,$5,$6,$7)', [d.id, a.number, a.title, a.body, a.page, i, JSON.stringify(a.facts)]);
          articles++;
        }
      }
      // Pré-remplissage de la fiche à partir du RC (seulement les champs vides, jamais d'écrasement)
      if (analysis) {
        if (analysis.deadline.iso) await tx.query(`UPDATE tender SET deadline=COALESCE(deadline, $2::timestamp AT TIME ZONE 'Europe/Paris') WHERE id=$1`, [id, analysis.deadline.iso]);
        if (analysis.visit.value) await tx.query(`UPDATE tender SET visit_info=CASE WHEN visit_info='' THEN $2 ELSE visit_info END WHERE id=$1`, [id, `${analysis.visit.value} (RC p.${analysis.visit.page})`]);
      }
      await audit(tx, { userId: req.user!.id, action: 'tender.document_add', entity: 'tender', entityId: id, details: { fichier: filename, type: doc_type, texte: ex.status }, ip: req.ip });
      return { id: d.id, text_status: ex.status, pages: ex.pages.length, articles, analysis };
    });
  });

  app.get('/:id/documents/:did', read, async (req) => {
    const { id, did } = z.object({ id: uuid, did: uuid }).parse(req.params);
    const d = (await db.query('SELECT id, doc_type, original_name, pages, text_status, analysis FROM tender_document WHERE id=$2 AND tender_id=$1', [id, did])).rows[0];
    if (!d) throw new HttpError(404, 'Document introuvable.');
    const articles = (await db.query('SELECT id, number, title, body, page, facts FROM cctp_article WHERE document_id=$1 ORDER BY sort', [did])).rows;
    return { ...d, articles };
  });
  app.get('/:id/documents/:did/file', read, async (req, reply) => {
    const { id, did } = z.object({ id: uuid, did: uuid }).parse(req.params);
    const d = (await db.query('SELECT file_id, original_name FROM tender_document WHERE id=$2 AND tender_id=$1', [id, did])).rows[0];
    if (!d) throw new HttpError(404, 'Document introuvable.');
    const f = (await readStoredFile(db, cfg.STORAGE_DIR, d.file_id))!;
    return reply.type(f.meta.mime_type).header('Content-Security-Policy', "default-src 'none'").header('Content-Disposition', `${f.meta.mime_type === 'application/pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(d.original_name)}`).send(f.buffer);
  });
  app.delete('/:id/documents/:did', write, async (req) => {
    const { id, did } = z.object({ id: uuid, did: uuid }).parse(req.params);
    await db.query('DELETE FROM tender_document WHERE id=$2 AND tender_id=$1', [id, did]);
    return { ok: true };
  });
};
export default routes;
