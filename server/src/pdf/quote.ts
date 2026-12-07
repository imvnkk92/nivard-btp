/** PDF de devis / avenant — modèles particulier, professionnel, marché public. */
import { computeTotals, lineNumbers, amountInWords, type DocLine } from '../../../shared/quote.js';
import {
  createDoc, drawCompanyHeader, drawRecipient, drawTitleBand, drawTable, drawTotals, heading, paragraph, signatureBoxes, finalize,
  eur, num, pct, dateFr, ensureSpace, CONTENT_W, PAGE, COLORS, type Company, type Col, type TableRow,
} from './base.js';

export interface QuotePdfData {
  company: Company;
  logo: Buffer | null;
  quote: Record<string, string>;
  version: Record<string, string | null>;
  lines: (DocLine & { code?: string; description?: string; unit_code?: string | null })[];
  client: Record<string, string>;
  vatNotes: { rate: string; legal_note: string }[];
  signature?: Buffer | null;
  draft?: boolean;
}

export async function renderQuotePdf(d: QuotePdfData): Promise<Buffer> {
  const { company: c, quote: q, version: v, client: cl } = d;
  const isAvenant = v.kind === 'avenant';
  const tpl = q.template;
  const docNumber = isAvenant ? `${v.amendment_number ?? 'AVENANT (brouillon)'}` : `${q.number}${Number(v.version) > 1 ? ` – V${v.version}` : ''}`;
  const title = isAvenant ? `AVENANT N° ${docNumber}` : `DEVIS N° ${docNumber}`;
  const doc = createDoc({ title, subject: q.title });
  const totals = computeTotals(d.lines, { discount_pct: v.discount_pct, deposit_pct: v.deposit_pct });
  const validUntil = new Date(new Date(String(v.doc_date) + 'T12:00:00').getTime() + Number(v.validity_days) * 86400000);

  // ---- En-tête ----
  const hLeft = drawCompanyHeader(doc, c, d.logo);
  const recipient = [cl.name, q.contact_name ? `À l'attention de ${q.contact_name}` : '', cl.address_line1, cl.address_line2,
    [cl.postal_code, cl.city].filter(Boolean).join(' '), cl.siret && tpl !== 'particulier' ? `SIRET ${cl.siret}` : ''].filter(Boolean);
  const hRight = drawRecipient(doc, PAGE.top + 4, 'Client', recipient);
  doc.y = PAGE.top + Math.max(hLeft, hRight + 4) + 16;
  const meta: [string, string][] = [
    ['Date', dateFr(v.doc_date as string)],
    ['Validité', `${v.validity_days} jours (jusqu'au ${dateFr(validUntil)})`],
  ];
  if (isAvenant) meta.push(['Devis initial', q.number]);
  drawTitleBand(doc, doc.y, title, meta);
  if (d.draft) {
    doc.save().rotate(-30, { origin: [PAGE.width / 2, PAGE.height / 2] }).font('B').fontSize(70).fillColor('#e5e9ef')
      .text('BROUILLON', 60, PAGE.height / 2 - 40, { width: PAGE.width - 120, align: 'center' }).restore();
  }

  // ---- Objet et adresse des travaux ----
  doc.moveDown(0.6);
  doc.font('B').fontSize(9.5).fillColor(COLORS.ink).text(`Objet : ${q.title}`, PAGE.left, doc.y, { width: CONTENT_W });
  const siteAddr = [q.site_label, q.site_line1, q.site_line2, [q.site_postal, q.site_city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  if (siteAddr) doc.font('R').fontSize(8.5).text(`Adresse des travaux : ${siteAddr}`, { width: CONTENT_W });
  if (v.delay_text) doc.font('R').fontSize(8.5).text(`Délai d'exécution : ${v.delay_text}`, { width: CONTENT_W });
  doc.moveDown(0.5);
  paragraph(doc, v.intro_text ?? '');
  doc.moveDown(0.5);

  // ---- Tableau ----
  const numbers = lineNumbers(d.lines);
  const rates = new Set(d.lines.filter((l) => l.line_type === 'item').map((l) => Number(l.vat_rate)));
  const showVat = rates.size > 1;
  const showDiscount = d.lines.some((l) => l.line_type === 'item' && Number(l.discount_pct ?? 0) > 0);
  const cols: Col[] = [
    { key: 'n', label: tpl === 'marche_public' ? 'Art.' : 'N°', width: 38 },
    { key: 'designation', label: 'Désignation', width: 0 },
    { key: 'unit', label: 'U', width: 30, align: 'center' },
    { key: 'qty', label: 'Qté', width: 46, align: 'right' },
    { key: 'pu', label: 'PU HT', width: 62, align: 'right' },
    ...(showDiscount ? [{ key: 'disc', label: 'Rem.', width: 36, align: 'right' as const }] : []),
    ...(showVat ? [{ key: 'vat', label: 'TVA', width: 36, align: 'right' as const }] : []),
    { key: 'amount', label: 'Montant HT', width: 70, align: 'right' },
  ];
  cols[1].width = CONTENT_W - cols.reduce((a, x) => a + x.width, 0);

  const baseRows: TableRow[] = [];
  const optionRows: TableRow[] = [];
  const secTotals = new Map(totals.sections.map((s) => [s.index, s.total_ht]));
  const openSections: { idx: number; level: number }[] = [];
  const closeSections = (level: number, target: TableRow[]) => {
    while (openSections.length && openSections[openSections.length - 1].level >= level) {
      const s = openSections.pop()!;
      const l = d.lines[s.idx];
      target.push({ style: 'subtotal', cells: { designation: `Sous-total ${numbers[s.idx]} ${l.designation ?? ''}`.trim(), amount: eur(secTotals.get(s.idx)) } });
    }
  };
  d.lines.forEach((l, i) => {
    if (l.line_type === 'section') {
      closeSections(l.level ?? 1, baseRows);
      baseRows.push({ style: (l.level ?? 1) === 1 ? 'section' : 'section2', cells: { n: numbers[i], designation: l.designation ?? '' } });
      openSections.push({ idx: i, level: l.level ?? 1 });
      return;
    }
    if (l.line_type === 'text') {
      baseRows.push({ style: 'text', cells: { designation: l.designation ?? '' }, sub: l.description || undefined });
      return;
    }
    const row: TableRow = {
      cells: {
        n: tpl === 'marche_public' && l.code ? l.code : numbers[i], designation: l.designation ?? '', unit: l.unit_code ?? '',
        qty: num(l.quantity), pu: l.unit_price === null || l.unit_price === undefined || l.unit_price === '' ? 'à chiffrer' : eur(l.unit_price),
        disc: Number(l.discount_pct ?? 0) > 0 ? pct(l.discount_pct) : '', vat: pct(l.vat_rate), amount: eur(totals.line_amounts[i]),
      },
      sub: l.description || undefined,
    };
    (l.is_option ? optionRows : baseRows).push(row);
  });
  closeSections(0, baseRows);
  drawTable(doc, cols, baseRows);

  // ---- Totaux ----
  const tRows: { label: string; value: string; strong?: boolean; big?: boolean }[] = [];
  if (Number(totals.discount_amount) !== 0) {
    tRows.push({ label: 'Total HT avant remise', value: eur(totals.total_ht_brut) });
    tRows.push({ label: `Remise ${pct(v.discount_pct)}`, value: eur(-Number(totals.discount_amount)) });
  }
  tRows.push({ label: 'Total HT', value: eur(totals.total_ht), strong: true });
  for (const x of totals.vat) tRows.push({ label: `TVA ${pct(x.rate)} sur ${eur(x.base_ht)}`, value: eur(x.vat) });
  tRows.push({ label: 'Total TTC', value: eur(totals.total_ttc), big: true });
  if (Number(v.deposit_pct) > 0) tRows.push({ label: `Acompte ${pct(v.deposit_pct)} à la commande`, value: eur(totals.deposit_amount), strong: true });
  drawTotals(doc, tRows, 270);
  if (tpl === 'marche_public') paragraph(doc, `Arrêté le présent ${isAvenant ? 'avenant' : 'devis'} à la somme de ${amountInWords(totals.total_ttc)} TTC.`, { italic: true });

  if (optionRows.length) {
    heading(doc, 'Options (non comprises dans le total ci-dessus)');
    drawTable(doc, cols, [...optionRows, { style: 'total', cells: { designation: 'Total des options HT', amount: eur(totals.options_ht) } }]);
  }

  // ---- Conditions ----
  const cond: [string, string][] = [
    ['Conditions de règlement', (v.payment_terms || c.payment_terms || '') as string],
    ['Conditions particulières', (v.conditions ?? '') as string],
    ['Exclusions', (v.exclusions ?? '') as string],
    ['Observations', (v.observations ?? '') as string],
  ];
  for (const [t, body] of cond) if (body?.trim()) { heading(doc, t); paragraph(doc, body); }
  const notes = d.vatNotes.filter((n) => n.legal_note && totals.vat.some((x) => Number(x.rate) === Number(n.rate)));
  if (notes.length) { heading(doc, 'TVA'); for (const n of notes) paragraph(doc, `${pct(n.rate)} : ${n.legal_note}`); }
  if (tpl !== 'particulier' && c.late_penalty_text) { heading(doc, 'Pénalités'); paragraph(doc, c.late_penalty_text as string, { size: 7.5, color: COLORS.muted }); }
  if (tpl === 'particulier') {
    paragraph(doc, 'Devis gratuit. Ce devis est valable pour la durée indiquée ci-dessus ; au-delà, les prix pourront être révisés.', { size: 7.5, color: COLORS.muted });
  }

  // ---- Acceptation ----
  const accepted = v.status === 'accepte';
  doc.moveDown(0.4);
  signatureBoxes(doc,
    { title: `Pour ${c.legal_name || 'l\'entreprise'}`, body: c.manager_name ? `${c.manager_name}` : '' },
    accepted
      ? { title: 'Accepté par le client', body: `Le ${dateFr(v.accepted_at as string)} par ${v.accepted_by_name ?? ''}${v.accepted_note ? `\n${v.accepted_note}` : ''}`, image: d.signature }
      : { title: 'Bon pour accord du client', body: 'Date, nom, signature et cachet, précédés de la mention manuscrite « Bon pour accord »' });

  if (c.general_conditions?.trim()) {
    doc.addPage();
    heading(doc, 'Conditions générales');
    paragraph(doc, c.general_conditions, { size: 7.2 });
  }
  ensureSpace(doc, 0);
  return finalize(doc, c, c.quote_footer || undefined);
}
