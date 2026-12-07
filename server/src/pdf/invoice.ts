/** PDF des factures (acompte, situation, facture, avoir), bons de commande et relances. */
import { computeInvoiceTotals, lineNumbers, type DocLine } from '../../../shared/quote.js';
import {
  createDoc, drawCompanyHeader, drawRecipient, drawTitleBand, drawTable, drawTotals, heading, paragraph, finalize,
  eur, num, pct, dateFr, CONTENT_W, PAGE, COLORS, type Company, type Col, type TableRow,
} from './base.js';

const TITLES: Record<string, string> = { acompte: 'FACTURE D\'ACOMPTE', situation: 'FACTURE DE SITUATION', facture: 'FACTURE', avoir: 'AVOIR' };

export interface InvoicePdfData {
  invoice: Record<string, any>;
  lines: DocLine[];
  company: Company;
  client: Record<string, string>;
  site: Record<string, string> | null;
  logo: Buffer | null;
  credited: { number: string; issue_date: string } | null;
  quote: { number: string } | null;
  vatNotes: { rate: string; legal_note: string }[];
  statement: Record<string, any> | null;
}

export async function renderInvoicePdf(d: InvoicePdfData): Promise<Buffer> {
  const { invoice: inv, company: c, client: cl } = d;
  const draft = inv.status === 'brouillon';
  const title = `${TITLES[inv.type]} N° ${draft ? '(brouillon)' : inv.number}`;
  const doc = createDoc({ title });
  const t = computeInvoiceTotals(d.lines, inv.discount_pct, inv.retention_pct);

  const hL = drawCompanyHeader(doc, c, d.logo);
  const hR = drawRecipient(doc, PAGE.top + 4, 'Facturé à', [cl.name, cl.address_line1, cl.address_line2, [cl.postal_code, cl.city].filter(Boolean).join(' '),
    cl.siret ? `SIREN/SIRET : ${cl.siret}` : '', cl.vat_number ? `TVA : ${cl.vat_number}` : ''].filter(Boolean) as string[]);
  doc.y = PAGE.top + Math.max(hL, hR + 4) + 16;
  const meta: [string, string][] = [['Date', dateFr(inv.issue_date)]];
  if (inv.type !== 'avoir') meta.push(['Échéance', dateFr(inv.due_date)]);
  if (d.quote) meta.push(['Devis', d.quote.number]);
  if (d.credited) meta.push(['Avoir sur facture', `${d.credited.number} du ${dateFr(d.credited.issue_date)}`]);
  if (d.statement) meta.push(['Situation', `n° ${d.statement.rank}${d.statement.number ? ` (${d.statement.number})` : ''} arrêtée au ${dateFr(d.statement.period_end)}`]);
  drawTitleBand(doc, doc.y, title, meta);
  if (draft) {
    doc.save().rotate(-30, { origin: [PAGE.width / 2, PAGE.height / 2] }).font('B').fontSize(70).fillColor('#e5e9ef')
      .text('BROUILLON', 60, PAGE.height / 2 - 40, { width: PAGE.width - 120, align: 'center' }).restore();
  }
  doc.moveDown(0.6);
  if (inv.title) doc.font('B').fontSize(9.5).fillColor(COLORS.ink).text(`Objet : ${inv.title}`, PAGE.left, doc.y, { width: CONTENT_W });
  if (d.site) doc.font('R').fontSize(8.5).text(`Chantier ${d.site.code} – ${d.site.name}${d.site.address_line1 ? ` – ${d.site.address_line1} ${d.site.postal_code ?? ''} ${d.site.city ?? ''}` : ''}`, { width: CONTENT_W });
  doc.font('R').fontSize(8).fillColor(COLORS.muted).text('Nature de l\'opération : prestation de services (travaux de bâtiment)', { width: CONTENT_W });
  doc.moveDown(0.5);

  // Détail de la situation (avancement cumulé)
  if (d.statement) {
    const cols: Col[] = [
      { key: 'designation', label: 'Ouvrage', width: 0 }, { key: 'contract', label: 'Marché HT', width: 70, align: 'right' },
      { key: 'pct', label: '% cumulé', width: 52, align: 'right' }, { key: 'cum', label: 'Cumul HT', width: 70, align: 'right' },
      { key: 'prev', label: 'Antérieur HT', width: 70, align: 'right' }, { key: 'period', label: 'Période HT', width: 70, align: 'right' },
    ];
    cols[0].width = CONTENT_W - cols.reduce((a, x) => a + x.width, 0);
    const rows: TableRow[] = d.statement.lines.map((l: Record<string, string>) => ({ cells: {
      designation: l.designation, contract: eur(l.contract_ht), pct: pct(Number(l.cumulative_pct).toFixed(2)), cum: eur(l.cumulative_ht), prev: eur(l.previous_ht), period: eur(l.period_ht),
    } }));
    rows.push({ style: 'total', cells: { designation: 'Total', contract: eur(d.statement.contract_ht), pct: Number(d.statement.contract_ht) ? pct((Number(d.statement.cumulative_ht) / Number(d.statement.contract_ht) * 100).toFixed(2)) : '',
      cum: eur(d.statement.cumulative_ht), prev: eur(d.statement.previous_ht), period: eur(d.statement.period_ht) } });
    drawTable(doc, cols, rows, { fontSize: 8 });
    doc.moveDown(0.6);
  }

  const showVat = new Set(d.lines.filter((l) => l.line_type === 'item').map((l) => Number(l.vat_rate))).size > 1;
  const cols: Col[] = [
    { key: 'n', label: 'N°', width: 30 }, { key: 'designation', label: 'Désignation', width: 0 }, { key: 'unit', label: 'U', width: 28, align: 'center' },
    { key: 'qty', label: 'Qté', width: 44, align: 'right' }, { key: 'pu', label: 'PU HT', width: 66, align: 'right' },
    ...(showVat ? [{ key: 'vat', label: 'TVA', width: 36, align: 'right' as const }] : []), { key: 'amount', label: 'Montant HT', width: 72, align: 'right' },
  ];
  cols[1].width = CONTENT_W - cols.reduce((a, x) => a + x.width, 0);
  const numbers = lineNumbers(d.lines);
  drawTable(doc, cols, d.lines.map((l, i): TableRow => {
    if (l.line_type === 'section') return { style: (l.level ?? 1) === 1 ? 'section' : 'section2', cells: { n: numbers[i], designation: l.designation ?? '' } };
    if (l.line_type === 'text') return { style: 'text', cells: { designation: l.designation ?? '' } };
    return { style: (l as { is_deduction?: boolean }).is_deduction ? 'muted' : 'item', sub: (l as { description?: string }).description || undefined,
      cells: { n: numbers[i], designation: l.designation ?? '', unit: (l as { unit_code?: string }).unit_code ?? '', qty: num(l.quantity), pu: eur(l.unit_price), vat: pct(l.vat_rate), amount: eur(t.line_amounts[i]) } };
  }));

  const rows: { label: string; value: string; strong?: boolean; big?: boolean }[] = [];
  if (Number(t.discount_amount)) { rows.push({ label: 'Total HT avant remise', value: eur(t.total_ht_brut) }, { label: `Remise ${pct(inv.discount_pct)}`, value: eur(-Number(t.discount_amount)) }); }
  rows.push({ label: 'Total HT', value: eur(t.total_ht), strong: true });
  for (const v of t.vat) rows.push({ label: `TVA ${pct(v.rate)} sur ${eur(v.base_ht)}`, value: eur(v.vat) });
  rows.push({ label: inv.type === 'avoir' ? 'Total TTC de l\'avoir' : 'Total TTC', value: eur(t.total_ttc), big: inv.type === 'avoir' || Number(inv.retention_amount) === 0 });
  if (Number(inv.retention_amount) > 0) {
    rows.push({ label: `Retenue de garantie ${pct(inv.retention_pct)}`, value: eur(-Number(inv.retention_amount)) });
    rows.push({ label: 'Net à payer TTC', value: eur(inv.net_to_pay), big: true });
  }
  drawTotals(doc, rows, 270);

  if (inv.type !== 'avoir') {
    heading(doc, 'Règlement');
    paragraph(doc, [
      `À régler au plus tard le ${dateFr(inv.due_date)}.${inv.payment_terms ? ` ${inv.payment_terms}` : ''}`,
      c.iban ? `Virement : ${c.bank_name ? `${c.bank_name} – ` : ''}IBAN ${c.iban}${c.bic ? ` – BIC ${c.bic}` : ''}` : '',
      'Pas d\'escompte pour paiement anticipé.',
    ].filter(Boolean).join('\n'));
    if (cl.kind !== 'particulier') paragraph(doc, String(c.late_penalty_text ?? ''), { size: 7.5, color: COLORS.muted });
  } else if (d.credited) {
    paragraph(doc, `Cet avoir annule ou corrige tout ou partie de la facture ${d.credited.number}.`);
  }
  const notes = d.vatNotes.filter((n) => n.legal_note && t.vat.some((v) => Number(v.rate) === Number(n.rate)));
  for (const n of notes) paragraph(doc, `TVA ${pct(n.rate)} : ${n.legal_note}`, { size: 7.5 });
  paragraph(doc, String(c.vat_on_debits) === 'true' ? 'Option pour le paiement de la TVA d\'après les débits.' : 'TVA acquittée sur les encaissements.', { size: 7.5, color: COLORS.muted });
  if (inv.notes) { heading(doc, 'Observations'); paragraph(doc, inv.notes); }
  return finalize(doc, c, String(c.invoice_footer ?? '') || undefined);
}

export async function renderPurchaseOrderPdf(d: { po: Record<string, any>; lines: Record<string, any>[]; supplier: Record<string, string>; site: Record<string, string> | null; company: Company; logo: Buffer | null }): Promise<Buffer> {
  const { po, company: c, supplier: s } = d;
  const doc = createDoc({ title: `Bon de commande ${po.number}` });
  const hL = drawCompanyHeader(doc, c, d.logo);
  const hR = drawRecipient(doc, PAGE.top + 4, 'Fournisseur', [s.name, s.contact_name ? `À l'attention de ${s.contact_name}` : '', s.address_line1, [s.postal_code, s.city].filter(Boolean).join(' '), s.email].filter(Boolean));
  doc.y = PAGE.top + Math.max(hL, hR + 4) + 16;
  const meta: [string, string][] = [['Date', dateFr(po.order_date)]];
  if (po.expected_date) meta.push(['Livraison souhaitée', dateFr(po.expected_date)]);
  if (d.site) meta.push(['Chantier', `${d.site.code} – ${d.site.name}`]);
  drawTitleBand(doc, doc.y, `BON DE COMMANDE N° ${po.number}`, meta);
  if (po.status === 'brouillon') {
    doc.save().rotate(-30, { origin: [PAGE.width / 2, PAGE.height / 2] }).font('B').fontSize(70).fillColor('#e5e9ef').text('BROUILLON', 60, PAGE.height / 2 - 40, { width: PAGE.width - 120, align: 'center' }).restore();
  }
  doc.moveDown(0.6);
  if (po.delivery_address) paragraph(doc, `Adresse de livraison : ${po.delivery_address}`);
  doc.moveDown(0.4);
  const cols: Col[] = [{ key: 'ref', label: 'Réf.', width: 70 }, { key: 'designation', label: 'Désignation', width: 0 }, { key: 'unit', label: 'U', width: 30, align: 'center' },
    { key: 'qty', label: 'Qté', width: 50, align: 'right' }, { key: 'pu', label: 'PU HT', width: 66, align: 'right' }, { key: 'amount', label: 'Montant HT', width: 74, align: 'right' }];
  cols[1].width = CONTENT_W - cols.reduce((a, x) => a + x.width, 0);
  drawTable(doc, cols, d.lines.map((l) => ({ cells: { ref: l.supplier_ref, designation: l.designation, unit: l.unit_code ?? '', qty: num(l.quantity), pu: eur(l.unit_price), amount: eur(l.amount_ht) } })));
  drawTotals(doc, [{ label: 'Total HT', value: eur(po.total_ht), strong: true }, { label: 'TVA', value: eur(po.total_vat) }, { label: 'Total TTC', value: eur(po.total_ttc), big: true }], 240);
  if (po.notes) { heading(doc, 'Instructions'); paragraph(doc, po.notes); }
  paragraph(doc, 'Merci de rappeler le numéro de commande sur le bon de livraison et la facture.', { size: 7.5, color: COLORS.muted });
  return finalize(doc, c);
}

export async function renderReminderPdf(d: { invoice: Record<string, any>; balance: string; level: number; company: Company; logo: Buffer | null; client: Record<string, string> }): Promise<Buffer> {
  const { invoice: inv, company: c, client: cl } = d;
  const titles = ['', 'RELANCE', 'DEUXIÈME RELANCE', 'MISE EN DEMEURE DE PAYER'];
  const doc = createDoc({ title: `${titles[d.level]} – ${inv.number}` });
  const hL = drawCompanyHeader(doc, c, d.logo);
  const hR = drawRecipient(doc, PAGE.top + 4, 'Destinataire', [cl.name, cl.address_line1, [cl.postal_code, cl.city].filter(Boolean).join(' ')].filter(Boolean));
  doc.y = PAGE.top + Math.max(hL, hR + 4) + 16;
  drawTitleBand(doc, doc.y, titles[d.level], [['Date', dateFr(new Date())], ['Facture', `${inv.number} du ${dateFr(inv.issue_date)}`], ['Échéance', dateFr(inv.due_date)]]);
  doc.moveDown(1);
  const body = [
    'Madame, Monsieur,',
    `Sauf erreur de notre part, la facture ${inv.number} d'un montant de ${eur(inv.net_to_pay)} TTC, échue le ${dateFr(inv.due_date)}, présente un solde impayé de ${eur(d.balance)}.`,
    d.level === 1 ? 'Nous vous remercions de bien vouloir procéder à son règlement dans les meilleurs délais. Si votre paiement a été effectué entre-temps, merci de ne pas tenir compte de ce courrier.'
      : d.level === 2 ? 'Malgré notre précédente relance, ce montant reste dû. Nous vous demandons de régulariser la situation sous huit jours.'
        : 'Malgré nos relances, cette somme demeure impayée. Par la présente, nous vous mettons en demeure de régler ce montant sous huit jours à compter de la réception de ce courrier. À défaut, nous engagerons les procédures de recouvrement prévues par la loi. Des pénalités de retard et l\'indemnité forfaitaire pour frais de recouvrement (40 €) sont exigibles pour les clients professionnels.',
    c.iban ? `Coordonnées bancaires : IBAN ${c.iban}${c.bic ? ` – BIC ${c.bic}` : ''}` : '',
    'Nous vous prions d\'agréer, Madame, Monsieur, nos salutations distinguées.',
    String(c.manager_name ?? c.legal_name ?? ''),
  ].filter(Boolean);
  for (const p of body) { paragraph(doc, p, { size: 9.5 }); doc.moveDown(0.5); }
  return finalize(doc, c);
}
