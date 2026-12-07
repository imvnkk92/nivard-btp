import type { FastifyPluginAsync } from 'fastify';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { withTx, type Tx } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../app.js';
import { numField } from '../prices.js';
import { nextDocumentNumber } from '../sequences.js';
import { readStoredFile } from '../files.js';
import { loadCompany } from '../pdf/base.js';
import { renderInvoicePdf, renderReminderPdf } from '../pdf/invoice.js';
import {
  invDraftSchema, writeLines, createDraft, getInvoice, loadInvLines, depositLines, depositDeductionLines, contractLines, acceptedVersion,
  validateInvoice, invoicePdfData, type InvLine,
} from '../invoicing.js';

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide');
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const BALANCE = `COALESCE(b.balance, 0)`;

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;
  const read = { preHandler: app.requirePerm('invoices.read') };
  const write = { preHandler: app.requirePerm('invoices.write') };
  const validate = { preHandler: app.requirePerm('invoices.validate') };

  app.get('/', read, async (req) => {
    const q = z.object({
      q: z.string().max(100).optional(), type: z.enum(['acompte', 'situation', 'facture', 'avoir']).optional(),
      status: z.enum(['brouillon', 'emise', 'impayee', 'en_retard', 'payee']).optional(), client_id: uuid.optional(), site_id: uuid.optional(),
      from: day.optional(), to: day.optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(500).default(100),
    }).parse(req.query);
    const w = ['true']; const p: unknown[] = [];
    if (q.q) { p.push(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`); w.push(`(i.number ILIKE $${p.length} OR i.title ILIKE $${p.length} OR c.name ILIKE $${p.length})`); }
    for (const [k, col] of [['type', 'i.type'], ['client_id', 'i.client_id'], ['site_id', 'i.site_id']] as const) if (q[k]) { p.push(q[k]); w.push(`${col}=$${p.length}`); }
    if (q.from) { p.push(q.from); w.push(`i.issue_date >= $${p.length}`); }
    if (q.to) { p.push(q.to); w.push(`i.issue_date <= $${p.length}`); }
    if (q.status === 'brouillon' || q.status === 'emise') { p.push(q.status); w.push(`i.status=$${p.length}`); }
    if (q.status === 'impayee') w.push(`i.status='emise' AND i.type<>'avoir' AND ${BALANCE} > 0.005`);
    if (q.status === 'en_retard') w.push(`i.status='emise' AND i.type<>'avoir' AND ${BALANCE} > 0.005 AND i.due_date < current_date`);
    if (q.status === 'payee') w.push(`i.status='emise' AND i.type<>'avoir' AND ${BALANCE} <= 0.005`);
    const from = `FROM invoice i JOIN client c ON c.id=i.client_id LEFT JOIN invoice_balance b ON b.id=i.id LEFT JOIN site s ON s.id=i.site_id`;
    const agg = (await db.query(`SELECT count(*) n, COALESCE(sum(CASE WHEN i.type='avoir' THEN -i.total_ht ELSE i.total_ht END),0) ht,
      COALESCE(sum(CASE WHEN i.type<>'avoir' AND i.status='emise' THEN ${BALANCE} ELSE 0 END),0) due ${from} WHERE ${w.join(' AND ')}`, p)).rows[0];
    p.push(q.pageSize, (q.page - 1) * q.pageSize);
    const rows = (await db.query(
      `SELECT i.id, i.number, i.type, i.status, i.title, i.issue_date, i.due_date, i.total_ht, i.total_ttc, i.net_to_pay, i.retention_amount, i.client_id, c.name AS client_name,
              s.code AS site_code, ${BALANCE} AS balance, (i.status='emise' AND i.type<>'avoir' AND ${BALANCE} > 0.005 AND i.due_date < current_date) AS overdue,
              (SELECT max(level) FROM invoice_reminder r WHERE r.invoice_id=i.id) AS reminder_level
         ${from} WHERE ${w.join(' AND ')} ORDER BY i.status='brouillon' DESC, i.issue_date DESC, i.number DESC NULLS FIRST LIMIT $${p.length - 1} OFFSET $${p.length}`, p)).rows;
    return { total: agg.n, total_ht: agg.ht, total_due: agg.due, rows };
  });

  app.get('/:id', read, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const inv = (await db.query(`SELECT i.*, c.name AS client_name, s.code AS site_code, s.name AS site_name, q.number AS quote_number, o.number AS credited_number, b.balance, b.paid, b.credited, b.retention_paid
      FROM invoice i JOIN client c ON c.id=i.client_id LEFT JOIN site s ON s.id=i.site_id LEFT JOIN quote q ON q.id=i.quote_id LEFT JOIN invoice o ON o.id=i.credited_invoice_id
      LEFT JOIN invoice_balance b ON b.id=i.id WHERE i.id=$1`, [id])).rows[0];
    if (!inv) throw new HttpError(404, 'Facture introuvable.');
    const [lines, payments, reminders, credits] = await Promise.all([
      loadInvLines(db, id),
      db.query('SELECT p.*, u.full_name AS user_name FROM payment p LEFT JOIN app_user u ON u.id=p.created_by WHERE invoice_id=$1 ORDER BY paid_on', [id]),
      db.query('SELECT r.*, u.full_name AS user_name FROM invoice_reminder r LEFT JOIN app_user u ON u.id=r.created_by WHERE invoice_id=$1 ORDER BY sent_on', [id]),
      db.query(`SELECT id, number, status, total_ttc, issue_date FROM invoice WHERE credited_invoice_id=$1 ORDER BY created_at`, [id]),
    ]);
    const statement = (await db.query('SELECT id, rank, number FROM progress_statement WHERE invoice_id=$1', [id])).rows[0] ?? null;
    return { ...inv, lines, payments: payments.rows, reminders: reminders.rows, credits: credits.rows, statement };
  });

  /** Facture libre (sans devis) */
  app.post('/', write, async (req) => {
    const b = z.object({ client_id: uuid, site_id: uuid.nullable().optional(), title: z.string().trim().max(300).default('') }).parse(req.body);
    return withTx(db, async (tx) => {
      const inv = await createDraft(tx, { type: 'facture', client_id: b.client_id, site_id: b.site_id ?? null, title: b.title }, req.user!.id);
      return { id: inv.id };
    });
  });

  app.post('/deposit', write, async (req) => {
    const b = z.object({ quote_id: uuid, pct: numField({ min: 0.01, max: 100 }) }).parse(req.body);
    return withTx(db, async (tx) => {
      const v = await acceptedVersion(tx, b.quote_id);
      const q = (await tx.query('SELECT q.*, s.id AS site_id FROM quote q LEFT JOIN site s ON s.quote_id=q.id WHERE q.id=$1', [b.quote_id])).rows[0];
      const pct = b.pct ?? v.deposit_pct;
      if (!Number(pct)) throw new HttpError(400, 'Indiquez le pourcentage d\'acompte.');
      const already = (await tx.query(`SELECT COALESCE(sum(total_ht),0) s FROM invoice WHERE quote_id=$1 AND type='acompte' AND status<>'brouillon'`, [b.quote_id])).rows[0].s;
      const lines = await depositLines(tx, b.quote_id, pct);
      const newHt = lines.reduce((a, l) => a.plus(l.unit_price!), new Decimal(0));
      if (new Decimal(already).plus(newHt).gt(v.total_ht)) throw new HttpError(400, 'Le total des acomptes dépasserait le montant du devis.');
      const inv = await createDraft(tx, { type: 'acompte', client_id: q.client_id, site_id: q.site_id, quote_id: q.id, title: `Acompte – ${q.title}` }, req.user!.id);
      const d = (await tx.query('SELECT issue_date, discount_pct FROM invoice WHERE id=$1', [inv.id])).rows[0];
      await writeLines(tx, inv.id, lines, '0', '0');
      await tx.query(`UPDATE invoice SET due_date=$2 WHERE id=$1`, [inv.id, d.issue_date]); // acompte payable à réception
      await audit(tx, { userId: req.user!.id, action: 'invoice.draft_deposit', entity: 'invoice', entityId: inv.id, details: { quote: q.number, pct }, ip: req.ip });
      return { id: inv.id };
    });
  });

  /** Facture finale d'un devis (sans situations) : toutes les lignes du marché + déduction des acomptes. */
  app.post('/final', write, async (req) => {
    const b = z.object({ quote_id: uuid }).parse(req.body);
    return withTx(db, async (tx) => {
      const q = (await tx.query('SELECT q.*, s.id AS site_id FROM quote q LEFT JOIN site s ON s.quote_id=q.id WHERE q.id=$1', [b.quote_id])).rows[0];
      if (!q) throw new HttpError(404, 'Devis introuvable.');
      await acceptedVersion(tx, q.id);
      if (q.site_id && (await tx.query(`SELECT 1 FROM progress_statement WHERE site_id=$1`, [q.site_id])).rowCount) {
        throw new HttpError(409, 'Ce chantier est facturé par situations : établissez la dernière situation à 100 %.');
      }
      if ((await tx.query(`SELECT 1 FROM invoice WHERE quote_id=$1 AND type='facture' AND status='emise'`, [q.id])).rowCount) throw new HttpError(409, 'Une facture finale a déjà été émise pour ce devis.');
      const contract = await contractLines(tx, q.id);
      const retention = (await tx.query('SELECT default_retention_pct FROM company_settings WHERE id=1')).rows[0].default_retention_pct;
      const inv = await createDraft(tx, { type: 'facture', client_id: q.client_id, site_id: q.site_id, quote_id: q.id, title: q.title, retention_pct: q.template === 'particulier' ? '0' : retention }, req.user!.id);
      const lines: InvLine[] = contract.map((l) => ({
        line_type: 'item', level: 1, designation: l.kind === 'avenant' ? `${l.designation} (avenant ${l.amendment_number})` : l.designation, description: l.description,
        unit_code: l.unit_code, quantity: l.quantity, unit_price: l.unit_price, discount_pct: l.discount_pct, vat_rate: l.vat_rate, quote_line_id: l.id, is_deduction: false,
      }));
      const ded = await depositDeductionLines(tx, q.id, new Decimal(1), inv.id);
      const v = await acceptedVersion(tx, q.id);
      await writeLines(tx, inv.id, [...lines, ...ded], v.discount_pct, inv.retention_pct);
      return { id: inv.id };
    });
  });

  app.put('/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = invDraftSchema.parse(req.body);
    return withTx(db, async (tx) => {
      const inv = await getInvoice(tx, id, true);
      if (inv.status !== 'brouillon') throw new HttpError(409, 'Facture validée : modification interdite (établissez un avoir).');
      if (inv.type === 'situation') {
        // Les lignes d'une situation viennent de l'état d'avancement : seuls dates, conditions et retenue sont modifiables
        const cur = (await loadInvLines(tx, id)) as InvLine[];
        b.lines = cur.map((l) => ({ ...l, quantity: l.quantity, unit_price: l.unit_price } as InvLine));
      }
      await tx.query('UPDATE invoice SET title=$2, issue_date=$3, due_date=$4, payment_terms=$5, notes=$6 WHERE id=$1', [id, b.title, b.issue_date, b.due_date, b.payment_terms, b.notes]);
      const t = await writeLines(tx, id, b.lines, b.discount_pct, b.retention_pct);
      return { totals: t };
    });
  });

  app.delete('/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTx(db, async (tx) => {
      const inv = await getInvoice(tx, id, true);
      if (inv.status !== 'brouillon') throw new HttpError(409, 'Facture validée : suppression interdite (établissez un avoir).');
      await tx.query('UPDATE progress_statement SET invoice_id=NULL WHERE invoice_id=$1 AND status=\'brouillon\'', [id]);
      if ((await tx.query('SELECT 1 FROM progress_statement WHERE invoice_id=$1', [id])).rowCount) throw new HttpError(409, 'Brouillon lié à une situation validée : validez-le.');
      await tx.query('DELETE FROM invoice WHERE id=$1', [id]);
      return { ok: true };
    });
  });

  app.post('/:id/recompute-deductions', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTx(db, async (tx) => {
      const inv = await getInvoice(tx, id, true);
      if (inv.status !== 'brouillon' || !inv.quote_id) throw new HttpError(409, 'Action impossible.');
      const lines = ((await loadInvLines(tx, id)) as InvLine[]).filter((l) => !l.is_deduction);
      const st = (await tx.query('SELECT cumulative_ht, contract_ht FROM progress_statement WHERE invoice_id=$1', [id])).rows[0];
      const ratio = st ? new Decimal(st.cumulative_ht).div(st.contract_ht) : new Decimal(1);
      const ded = await depositDeductionLines(tx, inv.quote_id, ratio, id);
      return { totals: await writeLines(tx, id, [...lines, ...ded], inv.discount_pct, inv.retention_pct) };
    });
  });

  app.post('/:id/validate', validate, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTx(db, async (tx) => {
      const number = await validateInvoice(tx, cfg.STORAGE_DIR, id, req.user!.id);
      await audit(tx, { userId: req.user!.id, action: 'invoice.validate', entity: 'invoice', entityId: id, details: { number }, ip: req.ip });
      return { number };
    });
  });

  app.post('/:id/credit', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ mode: z.enum(['total', 'partiel']).default('total'), reason: z.string().trim().max(500).default('') }).parse(req.body ?? {});
    return withTx(db, async (tx) => {
      const orig = await getInvoice(tx, id, true);
      if (orig.status !== 'emise' || orig.type === 'avoir') throw new HttpError(409, 'Un avoir ne peut porter que sur une facture émise.');
      const inv = await createDraft(tx, { type: 'avoir', client_id: orig.client_id, site_id: orig.site_id, quote_id: orig.quote_id, credited_invoice_id: orig.id, title: `Avoir sur facture ${orig.number}${b.reason ? ` – ${b.reason}` : ''}` }, req.user!.id);
      const lines = b.mode === 'total'
        ? (await loadInvLines(tx, id)).map((l) => ({ ...l })) as InvLine[]
        : [];
      await writeLines(tx, inv.id, lines, orig.discount_pct, '0');
      await tx.query('UPDATE invoice SET due_date=issue_date WHERE id=$1', [inv.id]);
      return { id: inv.id };
    });
  });

  app.get('/:id/pdf', read, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const inv = await getInvoice(db, id);
    const buf = inv.pdf_file_id ? (await readStoredFile(db, cfg.STORAGE_DIR, inv.pdf_file_id))!.buffer : await renderInvoicePdf(await invoicePdfData(db, cfg.STORAGE_DIR, id));
    return reply.type('application/pdf').header('Content-Disposition', `inline; filename="${inv.number ?? 'facture-brouillon'}.pdf"`).send(buf);
  });

  // ---- Règlements ----
  app.post('/:id/payments', validate, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ paid_on: day, amount: numField({ min: 0.01 }).refine((v) => v !== null, 'Montant obligatoire'),
      method: z.enum(['virement', 'cheque', 'especes', 'carte', 'prelevement', 'compensation', 'retenue_garantie']), reference: z.string().trim().max(100).default('') }).parse(req.body);
    return withTx(db, async (tx) => {
      const inv = await getInvoice(tx, id, true);
      if (inv.status !== 'emise' || inv.type === 'avoir') throw new HttpError(409, 'Règlement possible uniquement sur une facture émise.');
      const bal = (await tx.query('SELECT * FROM invoice_balance WHERE id=$1', [id])).rows[0];
      if (b.method === 'retenue_garantie') {
        const left = new Decimal(inv.retention_amount).minus(bal.retention_paid);
        if (new Decimal(b.amount!).gt(left.plus(0.005))) throw new HttpError(400, `Retenue de garantie restant à percevoir : ${left.toFixed(2).replace('.', ',')} €.`);
      } else if (new Decimal(b.amount!).gt(new Decimal(bal.balance).plus(0.005))) {
        throw new HttpError(400, `Montant supérieur au solde dû (${new Decimal(bal.balance).toFixed(2).replace('.', ',')} €).`);
      }
      const r = (await tx.query('INSERT INTO payment(invoice_id, paid_on, amount, method, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [id, b.paid_on, b.amount, b.method, b.reference, req.user!.id])).rows[0];
      if (b.method === 'retenue_garantie') await tx.query('UPDATE invoice SET retention_released_on=$2 WHERE id=$1', [id, b.paid_on]);
      await audit(tx, { userId: req.user!.id, action: 'payment.create', entity: 'invoice', entityId: id, details: { amount: b.amount, method: b.method }, ip: req.ip });
      return r;
    });
  });
  app.delete('/:id/payments/:pid', validate, async (req) => {
    const { id, pid } = z.object({ id: uuid, pid: uuid }).parse(req.params);
    const r = await db.query('DELETE FROM payment WHERE id=$2 AND invoice_id=$1 RETURNING amount, paid_on, method', [id, pid]);
    if (!r.rowCount) throw new HttpError(404, 'Règlement introuvable.');
    await audit(db, { userId: req.user!.id, action: 'payment.delete', entity: 'invoice', entityId: id, details: r.rows[0], ip: req.ip });
    return { ok: true };
  });

  // ---- Relances ----
  app.post('/:id/reminders', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ level: z.coerce.number().int().min(1).max(3), channel: z.enum(['email', 'courrier', 'telephone', 'recommande']).default('email'), note: z.string().max(1000).default('') }).parse(req.body);
    const inv = await getInvoice(db, id);
    const bal = (await db.query('SELECT balance FROM invoice_balance WHERE id=$1', [id])).rows[0];
    if (!bal || Number(bal.balance) <= 0.005) throw new HttpError(409, 'Facture soldée : pas de relance.');
    const r = (await db.query('INSERT INTO invoice_reminder(invoice_id, level, channel, note, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *', [id, b.level, b.channel, b.note, req.user!.id])).rows[0];
    await audit(db, { userId: req.user!.id, action: 'invoice.reminder', entity: 'invoice', entityId: inv.id, details: { level: b.level }, ip: req.ip });
    return r;
  });
  app.get('/:id/reminder.pdf', read, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { level } = z.object({ level: z.coerce.number().int().min(1).max(3).default(1) }).parse(req.query);
    const inv = await getInvoice(db, id);
    if (inv.status !== 'emise') throw new HttpError(409, 'Facture non émise.');
    const bal = (await db.query('SELECT balance FROM invoice_balance WHERE id=$1', [id])).rows[0];
    const { company, logo } = await loadCompany(db, cfg.STORAGE_DIR);
    const client = inv.client_snapshot ?? (await db.query('SELECT * FROM client WHERE id=$1', [inv.client_id])).rows[0];
    const buf = await renderReminderPdf({ invoice: inv, balance: new Decimal(bal.balance).toFixed(2), level, company, logo, client });
    return reply.type('application/pdf').header('Content-Disposition', `inline; filename="relance-${inv.number}.pdf"`).send(buf);
  });
};
export default routes;

/** Situations de travaux */
export const statementsRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const write = { preHandler: app.requirePerm('invoices.write') };
  const read = { preHandler: app.requirePerm('invoices.read') };

  async function previousCumul(tx: Tx | typeof db, siteId: string, rank: number) {
    return Object.fromEntries((await tx.query(
      `SELECT l.quote_line_id, l.cumulative_ht, l.cumulative_pct FROM progress_line l JOIN progress_statement s ON s.id=l.statement_id
        WHERE s.site_id=$1 AND s.status='validee' AND s.rank = (SELECT max(rank) FROM progress_statement WHERE site_id=$1 AND status='validee' AND rank < $2)`, [siteId, rank])).rows
      .map((r) => [r.quote_line_id, r]));
  }

  app.get('/', read, async (req) => {
    const { site_id } = z.object({ site_id: uuid }).parse(req.query);
    return (await db.query(`SELECT s.*, i.number AS invoice_number, i.status AS invoice_status FROM progress_statement s LEFT JOIN invoice i ON i.id=s.invoice_id WHERE s.site_id=$1 ORDER BY rank`, [site_id])).rows;
  });

  app.post('/', write, async (req) => {
    const { site_id } = z.object({ site_id: uuid }).parse(req.body);
    return withTx(db, async (tx) => {
      const site = (await tx.query('SELECT * FROM site WHERE id=$1 FOR UPDATE', [site_id])).rows[0];
      if (!site?.quote_id) throw new HttpError(400, 'Chantier sans devis accepté : situation impossible.');
      if ((await tx.query(`SELECT 1 FROM progress_statement WHERE site_id=$1 AND status='brouillon'`, [site_id])).rowCount) throw new HttpError(409, 'Une situation est déjà en cours.');
      if ((await tx.query(`SELECT 1 FROM invoice WHERE quote_id=$1 AND type='facture' AND status='emise'`, [site.quote_id])).rowCount) throw new HttpError(409, 'Facture finale déjà émise.');
      const rank = Number((await tx.query('SELECT COALESCE(max(rank),0) m FROM progress_statement WHERE site_id=$1', [site_id])).rows[0].m) + 1;
      const contract = await contractLines(tx, site.quote_id);
      const prev = await previousCumul(tx, site_id, rank);
      const retention = (await tx.query(`SELECT default_retention_pct FROM company_settings WHERE id=1`)).rows[0].default_retention_pct;
      const tpl = (await tx.query('SELECT template FROM quote WHERE id=$1', [site.quote_id])).rows[0].template;
      const st = (await tx.query(`INSERT INTO progress_statement(site_id, rank, retention_pct, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
        [site_id, rank, tpl === 'particulier' ? 0 : retention, req.user!.id])).rows[0];
      let contractHt = new Decimal(0), prevHt = new Decimal(0);
      for (const [i, l] of contract.entries()) {
        const p = prev[l.id];
        contractHt = contractHt.plus(l.amount_ht); prevHt = prevHt.plus(p?.cumulative_ht ?? 0);
        await tx.query(`INSERT INTO progress_line(statement_id, quote_line_id, sort, designation, unit_code, quantity, contract_ht, vat_rate, cumulative_pct, cumulative_ht, previous_ht, period_ht)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,0)`,
          [st.id, l.id, i, l.kind === 'avenant' ? `${l.designation} (avenant ${l.amendment_number})` : l.designation, l.unit_code, l.quantity, l.amount_ht, l.vat_rate, p?.cumulative_pct ?? 0, p?.cumulative_ht ?? 0]);
      }
      await tx.query('UPDATE progress_statement SET contract_ht=$2, cumulative_ht=$3, previous_ht=$3 WHERE id=$1', [st.id, contractHt.toFixed(2), prevHt.toFixed(2)]);
      return { id: st.id, rank };
    });
  });

  app.get('/:id', read, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const st = (await db.query(`SELECT s.*, i.number AS invoice_number FROM progress_statement s LEFT JOIN invoice i ON i.id=s.invoice_id WHERE s.id=$1`, [id])).rows[0];
    if (!st) throw new HttpError(404, 'Situation introuvable.');
    const lines = (await db.query('SELECT * FROM progress_line WHERE statement_id=$1 ORDER BY sort', [id])).rows;
    const prev = await previousCumul(db, st.site_id, st.rank);
    return { ...st, lines: lines.map((l) => ({ ...l, previous_pct: prev[l.quote_line_id]?.cumulative_pct ?? '0' })) };
  });

  /** Saisie des avancements cumulés (en % ou en montant) ; montants cumulés arrondis, période = cumul − antérieur. */
  app.put('/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({
      period_end: day, retention_pct: numField({ min: 0, max: 5 }).transform((v) => v ?? '0'),
      lines: z.array(z.object({ quote_line_id: uuid, cumulative_pct: numField({ min: 0, max: 100 }).transform((v) => v ?? '0') })).max(5000),
    }).parse(req.body);
    return withTx(db, async (tx) => {
      const st = (await tx.query('SELECT * FROM progress_statement WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!st) throw new HttpError(404, 'Situation introuvable.');
      if (st.status !== 'brouillon') throw new HttpError(409, 'Situation validée : modification interdite.');
      const prev = await previousCumul(tx, st.site_id, st.rank);
      const cur = Object.fromEntries((await tx.query('SELECT * FROM progress_line WHERE statement_id=$1', [id])).rows.map((l) => [l.quote_line_id, l]));
      let cum = new Decimal(0), prv = new Decimal(0);
      for (const l of b.lines) {
        const line = cur[l.quote_line_id];
        if (!line) throw new HttpError(400, 'Ligne inconnue dans cette situation.');
        const p = prev[l.quote_line_id];
        if (p && new Decimal(l.cumulative_pct).lt(p.cumulative_pct)) throw new HttpError(400, `« ${line.designation} » : l'avancement cumulé ne peut pas diminuer (${p.cumulative_pct} % déjà facturés). Établissez un avoir si nécessaire.`);
        const cumHt = r2(new Decimal(line.contract_ht).mul(l.cumulative_pct).div(100));
        const prevHt = new Decimal(p?.cumulative_ht ?? 0);
        await tx.query('UPDATE progress_line SET cumulative_pct=$3, cumulative_ht=$4, previous_ht=$5, period_ht=$6 WHERE statement_id=$1 AND quote_line_id=$2',
          [id, l.quote_line_id, l.cumulative_pct, cumHt.toFixed(2), prevHt.toFixed(2), cumHt.minus(prevHt).toFixed(2)]);
      }
      for (const l of (await tx.query('SELECT cumulative_ht, previous_ht FROM progress_line WHERE statement_id=$1', [id])).rows) { cum = cum.plus(l.cumulative_ht); prv = prv.plus(l.previous_ht); }
      await tx.query('UPDATE progress_statement SET period_end=$2, retention_pct=$3, cumulative_ht=$4, previous_ht=$5, period_ht=$6 WHERE id=$1',
        [id, b.period_end, b.retention_pct, cum.toFixed(2), prv.toFixed(2), cum.minus(prv).toFixed(2)]);
      return { cumulative_ht: cum.toFixed(2), previous_ht: prv.toFixed(2), period_ht: cum.minus(prv).toFixed(2) };
    });
  });

  /** Validation de la situation → numéro S, facture de situation en brouillon (avec déduction d'acompte). */
  app.post('/:id/validate', { preHandler: app.requirePerm('invoices.validate') }, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTx(db, async (tx) => {
      const st = (await tx.query('SELECT * FROM progress_statement WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!st) throw new HttpError(404, 'Situation introuvable.');
      if (st.status !== 'brouillon') throw new HttpError(409, 'Situation déjà validée.');
      if (new Decimal(st.period_ht).lte(0)) throw new HttpError(400, 'Aucun avancement nouveau sur cette période.');
      const site = (await tx.query('SELECT * FROM site WHERE id=$1', [st.site_id])).rows[0];
      const q = (await tx.query('SELECT * FROM quote WHERE id=$1', [site.quote_id])).rows[0];
      const v = await acceptedVersion(tx, q.id);
      const lines = (await tx.query('SELECT * FROM progress_line WHERE statement_id=$1 AND period_ht <> 0 ORDER BY sort', [id])).rows;
      const inv = await createDraft(tx, { type: 'situation', client_id: site.client_id, site_id: site.id, quote_id: q.id, title: `Situation n° ${st.rank} – ${q.title}`, retention_pct: st.retention_pct }, req.user!.id);
      const invLines: InvLine[] = lines.map((l) => ({
        line_type: 'item', level: 1, designation: l.designation, description: `Avancement cumulé ${new Decimal(l.cumulative_pct).toDecimalPlaces(2).toString().replace('.', ',')} % (antérieur ${new Decimal(l.previous_ht).toFixed(2).replace('.', ',')} € HT)`,
        unit_code: 'ft', quantity: '1', unit_price: l.period_ht, discount_pct: '0', vat_rate: l.vat_rate, quote_line_id: l.quote_line_id, is_deduction: false,
      }));
      const ratio = new Decimal(st.cumulative_ht).div(st.contract_ht);
      const ded = await depositDeductionLines(tx, q.id, ratio, inv.id);
      // la remise globale du devis s'applique aux travaux de la période, jamais aux déductions d'acompte
      await writeLines(tx, inv.id, [...invLines, ...ded], v.discount_pct, st.retention_pct);
      const number = await nextDocumentNumber(tx, 'situation');
      await tx.query(`UPDATE progress_statement SET status='validee', number=$2, invoice_id=$3 WHERE id=$1`, [id, number, inv.id]);
      await audit(tx, { userId: req.user!.id, action: 'statement.validate', entity: 'progress_statement', entityId: id, details: { number, invoice: inv.id }, ip: req.ip });
      return { number, invoice_id: inv.id };
    });
  });

  app.delete('/:id', write, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = await db.query(`DELETE FROM progress_statement WHERE id=$1 AND status='brouillon'`, [id]);
    if (!r.rowCount) throw new HttpError(409, 'Seule une situation en brouillon peut être supprimée.');
    return { ok: true };
  });
};
