import type { FastifyPluginAsync } from 'fastify';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { audit } from '../audit.js';

/**
 * Export comptable (format proche du FEC, CSV « ; », virgule décimale, UTF-8 avec BOM) :
 * journaux VT (ventes), HA (achats), BQ (encaissements). À faire valider par l'expert-comptable :
 * les comptes sont paramétrables dans les Paramètres.
 */
const HEAD = ['JournalCode', 'JournalLib', 'EcritureNum', 'EcritureDate', 'CompteNum', 'CompteLib', 'CompAuxNum', 'CompAuxLib', 'PieceRef', 'PieceDate', 'EcritureLib', 'Debit', 'Credit'];
const fmt = (d: Decimal) => d.toFixed(2).replace('.', ',');
const ymd = (s: string) => s.replace(/-/g, '');
const csv = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.get('/export.csv', { preHandler: app.requirePerm('invoices.validate') }, async (req, reply) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), journal: z.enum(['VT', 'HA', 'BQ', 'tous']).default('tous') }).parse(req.query);
    const s = (await db.query('SELECT * FROM company_settings WHERE id=1')).rows[0];
    const rows: string[][] = [];
    let n = 0;
    const push = (j: string, jl: string, date: string, acc: string, accLib: string, aux: string, auxLib: string, piece: string, lib: string, debit: Decimal, credit: Decimal) =>
      rows.push([j, jl, String(n), ymd(date), acc, accLib, aux, auxLib, piece, ymd(date), lib, fmt(debit), fmt(credit)]);
    const Z = new Decimal(0);
    if (q.journal === 'VT' || q.journal === 'tous') {
      const inv = (await db.query(`SELECT i.*, c.name AS client_name, c.account_code FROM invoice i JOIN client c ON c.id=i.client_id WHERE i.status='emise' AND i.issue_date BETWEEN $1 AND $2 ORDER BY i.issue_date, i.number`, [q.from, q.to])).rows;
      for (const i of inv) {
        n++;
        const sign = i.type === 'avoir' ? -1 : 1;
        const aux = i.account_code || `C${i.client_id.slice(0, 6).toUpperCase()}`;
        const lib = `${i.type === 'avoir' ? 'Avoir' : 'Facture'} ${i.number} ${i.client_name}`.slice(0, 100);
        const ttc = new Decimal(i.total_ttc), ret = new Decimal(i.retention_amount);
        const net = ttc.minus(ret);
        if (sign > 0) { push('VT', 'Ventes', i.issue_date, s.acc_customers, 'Clients', aux, i.client_name, i.number, lib, net, Z); if (ret.gt(0)) push('VT', 'Ventes', i.issue_date, s.acc_retention, 'Retenues de garantie', aux, i.client_name, i.number, lib, ret, Z); }
        else push('VT', 'Ventes', i.issue_date, s.acc_customers, 'Clients', aux, i.client_name, i.number, lib, Z, ttc);
        for (const v of i.vat_breakdown as { rate: string; base_ht: string; vat: string }[]) {
          const base = new Decimal(v.base_ht), vat = new Decimal(v.vat);
          push('VT', 'Ventes', i.issue_date, s.acc_sales, `Travaux TVA ${v.rate}%`, '', '', i.number, lib, sign < 0 ? base : Z, sign > 0 ? base : Z);
          if (!vat.isZero()) push('VT', 'Ventes', i.issue_date, s.acc_vat_collected, `TVA collectée ${v.rate}%`, '', '', i.number, lib, sign < 0 ? vat : Z, sign > 0 ? vat : Z);
        }
      }
    }
    if (q.journal === 'HA' || q.journal === 'tous') {
      const inv = (await db.query(`SELECT i.*, s.name AS supplier_name, s.account_code FROM supplier_invoice i JOIN supplier s ON s.id=i.supplier_id WHERE i.status<>'annulee' AND i.invoice_date BETWEEN $1 AND $2 ORDER BY i.invoice_date`, [q.from, q.to])).rows;
      for (const i of inv) {
        n++;
        const acc = i.category === 'sous_traitance' ? s.acc_subcontracting : i.category === 'materiau' ? s.acc_purchases : s.acc_other_purchases;
        const lib = `Facture ${i.supplier_ref} ${i.supplier_name}`.slice(0, 100);
        const aux = i.account_code || `F${i.supplier_id.slice(0, 6).toUpperCase()}`;
        push('HA', 'Achats', i.invoice_date, acc, 'Achats', '', '', i.supplier_ref, lib, new Decimal(i.amount_ht), Z);
        if (Number(i.amount_vat)) push('HA', 'Achats', i.invoice_date, s.acc_vat_deductible, 'TVA déductible', '', '', i.supplier_ref, lib, new Decimal(i.amount_vat), Z);
        push('HA', 'Achats', i.invoice_date, s.acc_suppliers, 'Fournisseurs', aux, i.supplier_name, i.supplier_ref, lib, Z, new Decimal(i.amount_ttc));
      }
    }
    if (q.journal === 'BQ' || q.journal === 'tous') {
      const pay = (await db.query(`SELECT p.*, i.number, c.name AS client_name, c.account_code, i.client_id FROM payment p JOIN invoice i ON i.id=p.invoice_id JOIN client c ON c.id=i.client_id
        WHERE p.paid_on BETWEEN $1 AND $2 ORDER BY p.paid_on`, [q.from, q.to])).rows;
      for (const p of pay) {
        n++;
        const aux = p.account_code || `C${p.client_id.slice(0, 6).toUpperCase()}`;
        const lib = `Règlement ${p.number} ${p.client_name}`.slice(0, 100);
        push('BQ', 'Banque', p.paid_on, s.acc_bank, 'Banque', '', '', p.number, lib, new Decimal(p.amount), Z);
        push('BQ', 'Banque', p.paid_on, p.method === 'retenue_garantie' ? s.acc_retention : s.acc_customers, p.method === 'retenue_garantie' ? 'Retenues de garantie' : 'Clients', aux, p.client_name, p.number, lib, Z, new Decimal(p.amount));
      }
    }
    const body = '﻿' + [HEAD, ...rows].map((r) => r.map(csv).join(';')).join('\r\n') + '\r\n';
    await audit(db, { userId: req.user!.id, action: 'accounting.export', details: q, ip: req.ip });
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="export-comptable-${q.journal}-${q.from}-${q.to}.csv"`).send(body);
  });
};
export default routes;
