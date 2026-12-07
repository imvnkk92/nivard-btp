/** Documents de chantier : DOE, PV de réception, liste de réserves, compte rendu, bon de réception, feuille de chiffrage. */
import { PDFDocument as PdfLib, StandardFonts, rgb } from 'pdf-lib';
import { lineNumbers, type DocLine } from '../../../shared/quote.js';
import {
  createDoc, drawCompanyHeader, drawRecipient, drawTitleBand, drawTable, drawTotals, heading, paragraph, signatureBoxes, finalize, ensureSpace,
  eur, num, pct, dateFr, CONTENT_W, PAGE, COLORS, type Company, type Col,
} from './base.js';

type R = Record<string, any>;

function header(doc: PDFKit.PDFDocument, c: Company, logo: Buffer | null, title: string, meta: [string, string][], recipient?: string[]) {
  const hL = drawCompanyHeader(doc, c, logo);
  const hR = recipient ? drawRecipient(doc, PAGE.top + 4, 'Maître d\'ouvrage', recipient) : 0;
  doc.y = PAGE.top + Math.max(hL, hR + 4) + 16;
  drawTitleBand(doc, doc.y, title, meta);
  doc.moveDown(0.8);
}

export async function renderReceptionPv(d: { site: R; client: R; reserves: R[]; company: Company; logo: Buffer | null; withReserves: boolean }) {
  const { site: s, company: c } = d;
  const doc = createDoc({ title: `PV de réception ${s.code}` });
  header(doc, c, d.logo, 'PROCÈS-VERBAL DE RÉCEPTION DES TRAVAUX', [['Chantier', `${s.code} – ${s.name}`], ['Adresse', [s.address_line1, s.postal_code, s.city].filter(Boolean).join(' ')], ['Date de réception', s.reception_date ? dateFr(s.reception_date) : '…… / …… / ……']],
    [d.client.name, d.client.address_line1, [d.client.postal_code, d.client.city].filter(Boolean).join(' ')].filter(Boolean));
  paragraph(doc, `Le maître d'ouvrage, après avoir procédé à la visite des travaux exécutés par ${c.legal_name} en présence de l'entreprise, déclare :`);
  doc.moveDown(0.5);
  const open = d.reserves.filter((r) => r.status === 'ouverte');
  const choices = [
    [!d.withReserves || open.length === 0, 'Prononcer la réception SANS réserve.'],
    [d.withReserves && open.length > 0, `Prononcer la réception AVEC les ${open.length} réserve(s) listée(s) ci-après, que l'entreprise s'engage à lever dans un délai de …… jours.`],
    [false, 'Refuser la réception pour les motifs suivants : ……………………………………………'],
  ] as const;
  for (const [checked, label] of choices) { doc.font('R').fontSize(9.5).fillColor(COLORS.ink).text(`${checked ? '☒' : '☐'}  ${label}`, PAGE.left + 10, doc.y, { width: CONTENT_W - 10 }); doc.moveDown(0.3); }
  if (d.withReserves && open.length) {
    heading(doc, 'Réserves');
    drawTable(doc, [{ key: 'n', label: 'N°', width: 30 }, { key: 'loc', label: 'Localisation', width: 120 }, { key: 'desc', label: 'Description', width: CONTENT_W - 30 - 120 - 80 }, { key: 'delay', label: 'Levée prévue', width: 80 }],
      open.map((r, i) => ({ cells: { n: String(i + 1), loc: r.location, desc: [r.title, r.body].filter(Boolean).join(' – '), delay: '' } })));
  }
  paragraph(doc, 'La réception fait courir les garanties légales : garantie de parfait achèvement (1 an), garantie biennale de bon fonctionnement (2 ans) et garantie décennale (10 ans).', { size: 7.5, color: COLORS.muted });
  doc.moveDown(0.5);
  signatureBoxes(doc, { title: 'L\'entreprise', body: `${c.legal_name}\nNom, date et signature` }, { title: 'Le maître d\'ouvrage', body: 'Nom, date et signature' });
  return finalize(doc, c);
}

export async function renderReserves(d: { site: R; reserves: R[]; company: Company; logo: Buffer | null }) {
  const doc = createDoc({ title: `Réserves ${d.site.code}` });
  const open = d.reserves.filter((r) => r.status === 'ouverte').length;
  header(doc, d.company, d.logo, 'LISTE DES RÉSERVES', [['Chantier', `${d.site.code} – ${d.site.name}`], ['État au', dateFr(new Date())], ['Réserves', `${d.reserves.length} dont ${open} non levée(s)`]]);
  drawTable(doc, [{ key: 'n', label: 'N°', width: 28 }, { key: 'date', label: 'Constatée', width: 58 }, { key: 'loc', label: 'Localisation', width: 100 },
    { key: 'desc', label: 'Description', width: CONTENT_W - 28 - 58 - 100 - 120 }, { key: 'state', label: 'État', width: 120 }],
  d.reserves.map((r, i) => ({ style: r.status === 'levee' ? 'muted' as const : 'item' as const, cells: { n: String(i + 1), date: dateFr(r.entry_date), loc: r.location, desc: [r.title, r.body].filter(Boolean).join(' – '),
    state: r.status === 'levee' ? `Levée le ${dateFr(r.lifted_at)}` : 'À lever' } })));
  return finalize(doc, d.company);
}

export async function renderEntry(d: { site: R; entry: R; company: Company; logo: Buffer | null }) {
  const titles: Record<string, string> = { compte_rendu: 'COMPTE RENDU DE CHANTIER', incident: 'FICHE INCIDENT', reserve: 'FICHE RÉSERVE' };
  const doc = createDoc({ title: `${titles[d.entry.kind] ?? 'FICHE'} ${d.site.code}` });
  header(doc, d.company, d.logo, titles[d.entry.kind] ?? 'FICHE D\'INTERVENTION', [['Chantier', `${d.site.code} – ${d.site.name}`], ['Date', dateFr(d.entry.entry_date)], ['Rédigé par', d.entry.author_name ?? '']]);
  if (d.entry.title) { doc.font('B').fontSize(11).fillColor(COLORS.ink).text(d.entry.title, PAGE.left, doc.y, { width: CONTENT_W }); doc.moveDown(0.4); }
  paragraph(doc, d.entry.body, { size: 9.5 });
  doc.moveDown(1);
  signatureBoxes(doc, { title: 'Pour l\'entreprise' }, { title: 'Visa du maître d\'ouvrage / maître d\'œuvre' });
  return finalize(doc, d.company);
}

export async function renderDeliveryNote(d: { po: R; delivery: R; lines: R[]; supplier: R; site: R | null; company: Company; logo: Buffer | null }) {
  const doc = createDoc({ title: `Réception ${d.po.number}` });
  header(doc, d.company, d.logo, 'BON DE RÉCEPTION', [['Commande', d.po.number], ['Fournisseur', d.supplier.name], ['BL fournisseur', d.delivery.supplier_ref || '—'], ['Reçu le', dateFr(d.delivery.received_on)], ...(d.site ? [['Chantier', `${d.site.code} – ${d.site.name}`] as [string, string]] : [])]);
  drawTable(doc, [{ key: 'ref', label: 'Réf.', width: 80 }, { key: 'designation', label: 'Désignation', width: CONTENT_W - 80 - 3 * 70 }, { key: 'ordered', label: 'Commandé', width: 70, align: 'right' },
    { key: 'received', label: 'Reçu', width: 70, align: 'right' }, { key: 'left', label: 'Reliquat', width: 70, align: 'right' }],
  d.lines.map((l) => ({ cells: { ref: l.supplier_ref, designation: l.designation, ordered: `${num(l.quantity)} ${l.unit_code ?? ''}`, received: num(l.received_now), left: num(l.remaining) } })));
  if (d.delivery.notes) { heading(doc, 'Observations'); paragraph(doc, d.delivery.notes); }
  signatureBoxes(doc, { title: 'Réceptionné par (NIVARD)' }, { title: 'Livreur' });
  return finalize(doc, d.company);
}

/** Feuille de chiffrage interne (déboursés, marges) — document confidentiel. */
export async function renderCostingSheet(d: { quote: R; version: R; lines: (DocLine & R)[]; company: Company }) {
  const doc = createDoc({ title: `Chiffrage ${d.quote.number}` });
  drawTitleBand(doc, PAGE.top, `FEUILLE DE CHIFFRAGE – ${d.quote.number} V${d.version.version}`, [['Objet', d.quote.title], ['Document', 'INTERNE – ne pas transmettre au client']]);
  doc.moveDown(0.8);
  const nums = lineNumbers(d.lines);
  const cols: Col[] = [{ key: 'n', label: 'N°', width: 30 }, { key: 'designation', label: 'Désignation', width: 0 }, { key: 'qty', label: 'Qté', width: 46, align: 'right' },
    { key: 'cost', label: 'Revient U', width: 60, align: 'right' }, { key: 'pu', label: 'PV U HT', width: 60, align: 'right' }, { key: 'tcost', label: 'Revient total', width: 66, align: 'right' },
    { key: 'amount', label: 'Vente HT', width: 66, align: 'right' }, { key: 'm', label: 'Marque', width: 44, align: 'right' }];
  cols[1].width = CONTENT_W - cols.reduce((a, x) => a + x.width, 0);
  let tc = 0, ta = 0;
  drawTable(doc, cols, d.lines.map((l, i): import('./base.js').TableRow => {
    if (l.line_type !== 'item') return { style: l.line_type === 'section' ? 'section' as const : 'text' as const, cells: { n: nums[i], designation: l.designation ?? '' } };
    const amount = Number(l.amount_ht ?? 0), cost = l.unit_cost === null ? null : Number(l.unit_cost) * Number(l.quantity);
    if (!l.is_option) { ta += amount; if (cost !== null) tc += cost; }
    return { style: l.is_option ? 'muted' as const : 'item' as const, cells: { n: nums[i], designation: `${l.designation}${l.is_option ? ' (option)' : ''}`, qty: num(l.quantity), cost: l.unit_cost === null ? '—' : eur(l.unit_cost), pu: eur(l.unit_price),
      tcost: cost === null ? '—' : eur(cost), amount: eur(amount), m: cost !== null && amount ? pct(((amount - cost) / amount * 100).toFixed(1)) : '' } };
  }), { fontSize: 7.5 });
  drawTotals(doc, [{ label: 'Total vente HT (avant remise)', value: eur(ta) }, { label: 'Total prix de revient (lignes chiffrées)', value: eur(tc) },
    { label: 'Marge brute', value: eur(ta - tc), strong: true }, { label: 'Taux de marque', value: ta ? pct(((ta - tc) / ta * 100).toFixed(2)) : '—', big: true }], 280);
  return finalize(doc, d.company, 'Document interne – confidentiel');
}

/**
 * DOE : page de garde + sommaire paginé + pièces (PDF fusionnés, images une par page).
 * Les fichiers d'un autre format sont listés au sommaire comme « non intégrés ».
 */
export async function renderDoe(d: { site: R; client: R; company: Company; logo: Buffer | null; parts: { section: string; title: string; mime: string; buffer: Buffer | null; generated?: boolean }[] }) {
  const out = await PdfLib.create();
  out.setTitle(`DOE ${d.site.code} – ${d.site.name}`);
  out.setCreator('NIVARD BTP Gestion');
  const font = await out.embedFont(StandardFonts.Helvetica), bold = await out.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89;
  // Caractères hors WinAnsi remplacés pour les polices standard
  const safe = (s: string) => s.replace(/[œŒ]/g, (m) => (m === 'œ' ? 'oe' : 'OE')).replace(/[’]/g, '\'').replace(/[–—]/g, '-').replace(/[^\x20-\x7E -ÿ€]/g, '');
  const cover = out.addPage([W, H]);
  if (d.logo) { try { const img = d.logo[0] === 0x89 ? await out.embedPng(d.logo) : await out.embedJpg(d.logo); const s = img.scaleToFit(200, 80); cover.drawImage(img, { x: 60, y: H - 140, width: s.width, height: s.height }); } catch { /* logo ignoré */ } }
  cover.drawText('DOSSIER DES OUVRAGES EXÉCUTÉS', { x: 60, y: H - 260, size: 24, font: bold, color: rgb(0.12, 0.23, 0.37) });
  const coverLines = [`Chantier : ${d.site.code} - ${d.site.name}`, `Adresse : ${[d.site.address_line1, d.site.postal_code, d.site.city].filter(Boolean).join(' ')}`,
    `Maître d'ouvrage : ${d.client.name}`, `Entreprise : ${d.company.legal_name}`, `Réception : ${d.site.reception_date ? dateFr(d.site.reception_date) : 'à compléter'}`, `Édité le : ${dateFr(new Date())}`];
  coverLines.forEach((l, i) => cover.drawText(safe(l), { x: 60, y: H - 320 - i * 22, size: 12, font }));
  const tocPage = out.addPage([W, H]);
  const toc: { section: string; title: string; page: number | null; note?: string }[] = [];
  for (const p of d.parts) {
    const start = out.getPageCount() + 1;
    if (p.buffer && p.mime === 'application/pdf') {
      try {
        const src = await PdfLib.load(p.buffer, { ignoreEncryption: false });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach((pg) => out.addPage(pg));
        toc.push({ section: p.section, title: p.title, page: start });
      } catch { toc.push({ section: p.section, title: p.title, page: null, note: 'PDF protégé ou illisible : non intégré' }); }
    } else if (p.buffer && (p.mime === 'image/png' || p.mime === 'image/jpeg')) {
      const img = p.mime === 'image/png' ? await out.embedPng(p.buffer) : await out.embedJpg(p.buffer);
      const pg = out.addPage([W, H]);
      const s = img.scaleToFit(W - 100, H - 160);
      pg.drawText(safe(p.title), { x: 50, y: H - 60, size: 12, font: bold });
      pg.drawImage(img, { x: (W - s.width) / 2, y: (H - 90 - s.height), width: s.width, height: s.height });
      toc.push({ section: p.section, title: p.title, page: start });
    } else {
      toc.push({ section: p.section, title: p.title, page: null, note: 'Format non intégrable : fourni séparément' });
    }
  }
  tocPage.drawText('SOMMAIRE', { x: 60, y: H - 80, size: 18, font: bold, color: rgb(0.12, 0.23, 0.37) });
  let y = H - 120, last = '';
  for (const t of toc) {
    if (y < 60) break;
    if (t.section !== last) { y -= 8; tocPage.drawText(safe(t.section), { x: 60, y, size: 11, font: bold }); y -= 18; last = t.section; }
    tocPage.drawText(safe(t.title).slice(0, 80), { x: 75, y, size: 10, font });
    tocPage.drawText(t.page ? `p. ${t.page}` : safe(t.note ?? ''), { x: t.page ? W - 100 : W - 300, y, size: t.page ? 10 : 8, font, color: t.page ? rgb(0, 0, 0) : rgb(0.6, 0.2, 0.1) });
    y -= 16;
  }
  const total = out.getPageCount();
  out.getPages().forEach((pg, i) => { if (i > 0) pg.drawText(`DOE ${safe(d.site.code)} - page ${i + 1} / ${total}`, { x: W - 190, y: 20, size: 7.5, font, color: rgb(0.4, 0.4, 0.4) }); });
  return { buffer: Buffer.from(await out.save()), toc };
}
void ensureSpace;
