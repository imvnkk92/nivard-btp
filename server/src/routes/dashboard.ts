import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { siteFinance } from '../sites.js';
import { STATUS_SQL } from '../quotes.js';

/**
 * Tableau de bord. Les montants distinguent : CA signé (devis + avenants acceptés, HT),
 * CA facturé (HT, TVA, TTC, avoirs déduits) et encaissements réels (règlements reçus).
 */
const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.get('/', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Connexion requise.' });
    const q = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(`${new Date().getFullYear()}-01-01`), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(`${new Date().getFullYear()}-12-31`),
      site_id: z.string().uuid().optional(), client_id: z.string().uuid().optional(), trade: z.string().max(10).optional(),
    }).parse(req.query);
    const fin = req.perms.has('dashboard.finance');
    const p = [q.from, q.to, q.client_id ?? null, q.site_id ?? null, q.trade ?? null];
    const out: Record<string, unknown> = { period: { from: q.from, to: q.to }, finance_visible: fin };

    // ---- Opérationnel (tous les rôles ayant accès aux modules) ----
    if (req.perms.has('quotes.read')) {
      out.quotes = (await db.query(`SELECT ${STATUS_SQL} AS status, count(*)::int AS n, ${fin ? 'COALESCE(sum(v.total_ht),0)' : 'NULL'} AS ht
        FROM quote q JOIN LATERAL (SELECT * FROM quote_version x WHERE x.quote_id=q.id AND x.kind='devis' ORDER BY version DESC LIMIT 1) v ON true
        WHERE NOT q.is_archived AND v.doc_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR q.client_id=$3) AND ($5::text IS NULL OR q.trade_code=$5)
          AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM site s WHERE s.quote_id=q.id AND s.id=$4)) GROUP BY 1`, p)).rows;
      out.quotes_expiring = (await db.query(`SELECT q.id, q.number, q.title, v.doc_date + v.validity_days AS expires FROM quote q JOIN LATERAL (SELECT * FROM quote_version x WHERE x.quote_id=q.id AND x.kind='devis' ORDER BY version DESC LIMIT 1) v ON true
        WHERE v.status='envoye' AND v.doc_date + v.validity_days BETWEEN current_date AND current_date + 7 ORDER BY 4`)).rows;
    }
    if (req.perms.has('sites.read')) {
      out.sites = (await db.query(`SELECT status, count(*)::int AS n FROM site WHERE ($1::uuid IS NULL OR client_id=$1) AND ($2::uuid IS NULL OR id=$2) AND ($3::text IS NULL OR trade_code=$3) GROUP BY status`, p.slice(2))).rows;
      out.late_sites = (await db.query(`SELECT id, code, name, planned_end FROM site WHERE status <> 'termine' AND planned_end < current_date ORDER BY planned_end`)).rows;
      out.late_tasks = (await db.query(`SELECT t.id, t.title, t.end_date, s.id AS site_id, s.code FROM site_task t JOIN site s ON s.id=t.site_id WHERE t.end_date < current_date AND t.progress_pct < 100 AND s.status <> 'termine' ORDER BY t.end_date LIMIT 30`)).rows;
      out.open_reserves = (await db.query(`SELECT count(*)::int n FROM site_entry WHERE kind='reserve' AND status='ouverte'`)).rows[0].n;
    }
    if (req.perms.has('tenders.read')) {
      out.tender_deadlines = (await db.query(`SELECT id, title, deadline, status FROM tender WHERE status IN ('a_etudier','a_chiffrer','en_preparation') AND deadline BETWEEN now() AND now() + interval '15 days' ORDER BY deadline`)).rows;
      out.new_notices = (await db.query(`SELECT count(DISTINCT group_id)::int n FROM tender_notice WHERE status='nouveau' AND (deadline IS NULL OR deadline > now())`)).rows[0].n;
    }
    if (req.perms.has('clients.read')) {
      out.reminders_due = (await db.query(`SELECT count(*)::int n FROM client_activity WHERE kind='relance' AND done_at IS NULL AND due_date <= current_date`)).rows[0].n;
    }
    if (!fin) return out;

    // ---- Financier ----
    out.signed = (await db.query(`SELECT COALESCE(sum(v.total_ht),0) AS ht, count(DISTINCT q.id)::int AS n FROM quote_version v JOIN quote q ON q.id=v.quote_id
      WHERE v.status='accepte' AND v.accepted_at::date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR q.client_id=$3) AND ($5::text IS NULL OR q.trade_code=$5)
        AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM site s WHERE s.quote_id=q.id AND s.id=$4))`, p)).rows[0];
    out.invoiced = (await db.query(`SELECT COALESCE(sum(CASE WHEN type='avoir' THEN -total_ht ELSE total_ht END),0) ht, COALESCE(sum(CASE WHEN type='avoir' THEN -total_vat ELSE total_vat END),0) vat,
        COALESCE(sum(CASE WHEN type='avoir' THEN -total_ttc ELSE total_ttc END),0) ttc FROM invoice i
      WHERE status='emise' AND issue_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR client_id=$3) AND ($4::uuid IS NULL OR site_id=$4)
        AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM quote q WHERE q.id=i.quote_id AND q.trade_code=$5))`, p)).rows[0];
    out.cashed = (await db.query(`SELECT COALESCE(sum(pa.amount),0) ttc FROM payment pa JOIN invoice i ON i.id=pa.invoice_id WHERE pa.paid_on BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR i.client_id=$3) AND ($4::uuid IS NULL OR i.site_id=$4)`, p.slice(0, 4))).rows[0];
    out.pending_quotes_ht = (await db.query(`SELECT COALESCE(sum(v.total_ht),0) ht FROM quote q JOIN LATERAL (SELECT * FROM quote_version x WHERE x.quote_id=q.id AND x.kind='devis' ORDER BY version DESC LIMIT 1) v ON true
      WHERE ${STATUS_SQL} = 'envoye' AND NOT q.is_archived`)).rows[0].ht;
    out.unpaid = (await db.query(`SELECT count(*)::int n, COALESCE(sum(b.balance),0) amount, COALESCE(sum(CASE WHEN i.due_date < current_date THEN b.balance ELSE 0 END),0) overdue
      FROM invoice i JOIN invoice_balance b ON b.id=i.id WHERE i.status='emise' AND b.balance > 0.005`)).rows[0];
    out.supplier_dues = (await db.query(`SELECT i.id, i.supplier_ref, s.name AS supplier, i.due_date, i.amount_ttc FROM supplier_invoice i JOIN supplier s ON s.id=i.supplier_id
      WHERE i.status='a_payer' AND i.due_date <= current_date + 30 ORDER BY i.due_date`)).rows;
    out.retentions_to_recover = (await db.query(`SELECT i.id, i.number, c.name AS client, i.retention_amount - b.retention_paid AS amount, s.reception_date, (s.reception_date + interval '1 year')::date AS release_from
      FROM invoice i JOIN invoice_balance b ON b.id=i.id JOIN client c ON c.id=i.client_id LEFT JOIN site s ON s.id=i.site_id
      WHERE i.status='emise' AND i.retention_amount - b.retention_paid > 0.005 ORDER BY release_from NULLS LAST`)).rows;
    out.monthly = (await db.query(`WITH m AS (SELECT generate_series(date_trunc('month', $1::date), date_trunc('month', $2::date), interval '1 month')::date AS month)
      SELECT to_char(m.month,'YYYY-MM') AS month,
        COALESCE((SELECT sum(CASE WHEN type='avoir' THEN -total_ht ELSE total_ht END) FROM invoice WHERE status='emise' AND date_trunc('month', issue_date)=m.month),0) AS invoiced_ht,
        COALESCE((SELECT sum(amount) FROM payment WHERE date_trunc('month', paid_on)=m.month),0) AS cashed_ttc,
        COALESCE((SELECT sum(v.total_ht) FROM quote_version v WHERE v.status='accepte' AND date_trunc('month', v.accepted_at)=m.month),0) AS signed_ht
      FROM m ORDER BY 1`, [q.from, q.to])).rows;
    // Chantiers actifs : budget, coûts réels, marges, alertes
    const active = (await db.query(`SELECT id, code, name, status FROM site WHERE status IN ('preparation','en_cours','suspendu') AND ($1::uuid IS NULL OR client_id=$1) AND ($2::uuid IS NULL OR id=$2) AND ($3::text IS NULL OR trade_code=$3) ORDER BY code LIMIT 60`, p.slice(2))).rows;
    out.site_finance = await Promise.all(active.map(async (s) => {
      const f = await siteFinance(db, s.id);
      return { ...s, sale: f.totals.sale, budget_cost: f.totals.budget_cost, real_cost: f.totals.real_cost, engaged: f.totals.engaged, forecast_margin: f.totals.forecast_margin,
        projected_margin: f.totals.projected_margin, progress: f.totals.physical_progress_pct, alerts: f.alerts };
    }));
    return out;
  });
};
export default routes;
