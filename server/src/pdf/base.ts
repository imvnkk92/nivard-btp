/**
 * Socle commun des documents PDF (devis, factures, commandes, situations, PV…) :
 * identité visuelle, en-tête avec logo, pied de page légal, pagination,
 * tableaux avec saut de page et répétition de l'en-tête de colonnes.
 */
import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../db.js';
import { readStoredFile } from '../files.js';

const FONT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');
export const COLORS = { ink: '#1c2430', muted: '#5f6b7a', line: '#d5dbe3', brand: '#1f3a5f', light: '#eef2f7', accent: '#d97a1e' };
export const PAGE = { width: 595.28, height: 841.89, left: 40, right: 40, top: 40, bottom: 62 };
export const CONTENT_W = PAGE.width - PAGE.left - PAGE.right;

export type Company = Record<string, string | null>;
export type Doc = PDFKit.PDFDocument;

// ---- Formats français ----
export function eur(v: string | number | null | undefined, opts: { blankZero?: boolean } = {}): string {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  if (opts.blankZero && n === 0) return '';
  const [i, d] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${d} €`;
}
export function num(v: string | number | null | undefined, max = 3): string {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  const s = n.toFixed(max).replace(/\.?0+$/, '');
  const [i, d] = s.split('.');
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (d ? ',' + d : '');
}
export const pct = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : `${num(v, 2)} %`);
export function dateFr(v: string | Date | null | undefined): string {
  if (!v) return '';
  const d = typeof v === 'string' ? new Date(v.length === 10 ? v + 'T12:00:00' : v) : v;
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Paris' });
}

export async function loadCompany(db: Db, storageDir: string): Promise<{ company: Company; logo: Buffer | null }> {
  const company = (await db.query('SELECT * FROM company_settings WHERE id=1')).rows[0] as Company;
  let logo: Buffer | null = null;
  if (company.logo_file_id) logo = (await readStoredFile(db, storageDir, company.logo_file_id))?.buffer ?? null;
  return { company, logo };
}

export function legalLine(c: Company): string {
  const parts = [
    c.legal_form && !(c.legal_name ?? '').toUpperCase().startsWith((c.legal_form ?? '').toUpperCase()) ? `${c.legal_name} (${c.legal_form})` : c.legal_name,
    c.share_capital ? `au capital de ${c.share_capital}` : '',
    [c.address_line1, c.postal_code, c.city].filter(Boolean).join(' '),
    c.siret ? `SIRET ${c.siret}` : '',
    c.ape_code ? `APE ${c.ape_code}` : '',
    c.rcs ? c.rcs : '',
    c.vat_number ? `TVA ${c.vat_number}` : '',
  ];
  return parts.filter(Boolean).join(' – ');
}

export function createDoc(meta: { title: string; subject?: string }): Doc {
  const doc = new PDFDocument({
    size: 'A4', bufferPages: true, autoFirstPage: true,
    margins: { top: PAGE.top, bottom: PAGE.bottom, left: PAGE.left, right: PAGE.right },
    info: { Title: meta.title, Subject: meta.subject ?? meta.title, Creator: 'NIVARD BTP Gestion', Producer: 'NIVARD BTP Gestion' },
    lang: 'fr-FR',
  });
  doc.registerFont('R', path.join(FONT_DIR, 'DejaVuSans.ttf'));
  doc.registerFont('B', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
  doc.registerFont('I', path.join(FONT_DIR, 'DejaVuSans-Oblique.ttf'));
  doc.registerFont('C', path.join(FONT_DIR, 'DejaVuSansCondensed.ttf'));
  doc.registerFont('CB', path.join(FONT_DIR, 'DejaVuSansCondensed-Bold.ttf'));
  doc.font('R').fontSize(9).fillColor(COLORS.ink);
  return doc;
}

/** Bloc entreprise + logo en haut à gauche ; retourne la hauteur occupée. */
export function drawCompanyHeader(doc: Doc, c: Company, logo: Buffer | null): number {
  const x = PAGE.left, y0 = PAGE.top;
  let y = y0;
  if (logo) {
    try { doc.image(logo, x, y, { fit: [170, 62] }); y += 68; } catch { /* logo illisible : ignoré */ }
  }
  doc.font('B').fontSize(11).fillColor(COLORS.brand).text(c.legal_name || '', x, y, { width: 260 });
  y = doc.y + 2;
  doc.font('R').fontSize(8.5).fillColor(COLORS.ink);
  const lines = [
    c.address_line1, c.address_line2, [c.postal_code, c.city].filter(Boolean).join(' '),
    [c.phone ? `Tél. ${c.phone}` : '', c.email].filter(Boolean).join(' – '),
    c.website,
  ].filter(Boolean) as string[];
  doc.text(lines.join('\n'), x, y, { width: 260, lineGap: 1 });
  return doc.y - y0;
}

/** Cadre destinataire (client) à droite. */
export function drawRecipient(doc: Doc, y: number, title: string, lines: string[]): number {
  const x = PAGE.left + CONTENT_W - 245, w = 245;
  doc.font('R').fontSize(7.5).fillColor(COLORS.muted).text(title.toUpperCase(), x + 10, y + 7, { width: w - 20 });
  doc.font('B').fontSize(10).fillColor(COLORS.ink).text(lines[0] ?? '', x + 10, doc.y + 2, { width: w - 20 });
  doc.font('R').fontSize(9).text(lines.slice(1).filter(Boolean).join('\n'), x + 10, doc.y + 1, { width: w - 20, lineGap: 1 });
  const h = doc.y - y + 8;
  doc.roundedRect(x, y, w, h, 4).lineWidth(0.8).strokeColor(COLORS.line).stroke();
  return h;
}

export function drawTitleBand(doc: Doc, y: number, title: string, meta: [string, string][]): number {
  doc.font('B').fontSize(15).fillColor(COLORS.brand).text(title, PAGE.left, y, { width: CONTENT_W });
  let yy = doc.y + 4;
  doc.fontSize(8.5);
  for (const [k, v] of meta) {
    doc.font('R').fillColor(COLORS.muted).text(`${k} : `, PAGE.left, yy, { continued: true }).font('B').fillColor(COLORS.ink).text(v);
    yy = doc.y + 1;
  }
  return yy - y;
}

export function ensureSpace(doc: Doc, h: number, onNewPage?: () => void): void {
  if (doc.y + h > PAGE.height - PAGE.bottom) {
    doc.addPage();
    doc.y = PAGE.top;
    onNewPage?.();
  }
}

export interface Col { key: string; label: string; width: number; align?: 'left' | 'right' | 'center' }
export interface TableRow {
  cells: Record<string, string>;
  style?: 'section' | 'section2' | 'item' | 'text' | 'subtotal' | 'total' | 'muted';
  sub?: string;                 // texte secondaire sous la désignation (description)
  subKey?: string;              // colonne qui porte le texte secondaire
}

/** Tableau avec retour à la ligne, sauts de page et en-tête répété. */
export function drawTable(doc: Doc, cols: Col[], rows: TableRow[], opts: { fontSize?: number } = {}): void {
  const fs = opts.fontSize ?? 8.5;
  const pad = 4;
  const xs: number[] = [];
  cols.reduce((x, c) => { xs.push(x); return x + c.width; }, PAGE.left);
  const header = () => {
    const y = doc.y;
    doc.rect(PAGE.left, y, CONTENT_W, 18).fill(COLORS.brand);
    doc.font('CB').fontSize(8).fillColor('#ffffff');
    cols.forEach((c, i) => doc.text(c.label, xs[i] + pad, y + 5, { width: c.width - 2 * pad, align: c.align ?? 'left', lineBreak: false }));
    doc.y = y + 18;
    doc.fillColor(COLORS.ink);
  };
  header();
  for (const r of rows) {
    const st = r.style ?? 'item';
    const font = st === 'section' || st === 'section2' || st === 'subtotal' || st === 'total' ? 'B' : st === 'text' ? 'I' : 'R';
    const size = st === 'section' ? fs + 0.5 : fs;
    doc.font(font).fontSize(size);
    const heights = cols.map((c) => doc.heightOfString(r.cells[c.key] ?? '', { width: c.width - 2 * pad }));
    let subH = 0;
    if (r.sub) {
      const sc = cols.find((c) => c.key === (r.subKey ?? 'designation'))!;
      doc.font('R').fontSize(fs - 1);
      subH = doc.heightOfString(r.sub, { width: sc.width - 2 * pad }) + 2;
    }
    const h = Math.max(...heights) + subH + 2 * pad;
    ensureSpace(doc, h + 2, header);
    const y = doc.y;
    if (st === 'section') doc.rect(PAGE.left, y, CONTENT_W, h).fill(COLORS.light);
    if (st === 'section2') doc.rect(PAGE.left, y, CONTENT_W, h).fill('#f6f8fb');
    if (st === 'total') doc.rect(PAGE.left, y, CONTENT_W, h).fill(COLORS.light);
    doc.fillColor(st === 'muted' ? COLORS.muted : st === 'section' ? COLORS.brand : COLORS.ink).font(font).fontSize(size);
    cols.forEach((c, i) => {
      const t = r.cells[c.key];
      if (t) doc.text(t, xs[i] + pad, y + pad, { width: c.width - 2 * pad, align: c.align ?? 'left' });
    });
    if (r.sub) {
      const i = cols.findIndex((c) => c.key === (r.subKey ?? 'designation'));
      doc.font('R').fontSize(fs - 1).fillColor(COLORS.muted).text(r.sub, xs[i] + pad, y + pad + heights[i] + 2, { width: cols[i].width - 2 * pad });
    }
    doc.moveTo(PAGE.left, y + h).lineTo(PAGE.left + CONTENT_W, y + h).lineWidth(0.4).strokeColor(COLORS.line).stroke();
    doc.y = y + h;
    doc.fillColor(COLORS.ink);
  }
}

/** Encadré de totaux aligné à droite. */
export function drawTotals(doc: Doc, rows: { label: string; value: string; strong?: boolean; big?: boolean }[], width = 250): void {
  const x = PAGE.left + CONTENT_W - width;
  const h = rows.reduce((a, r) => a + (r.big ? 20 : 15), 8);
  ensureSpace(doc, h + 10);
  let y = doc.y + 8;
  const top = y;
  for (const r of rows) {
    const rh = r.big ? 20 : 15;
    if (r.big) doc.rect(x, y, width, rh).fill(COLORS.brand);
    doc.font(r.strong || r.big ? 'B' : 'R').fontSize(r.big ? 10.5 : 9).fillColor(r.big ? '#ffffff' : COLORS.ink);
    doc.text(r.label, x + 8, y + (r.big ? 5 : 3), { width: width * 0.58 - 8 });
    doc.text(r.value, x + width * 0.58, y + (r.big ? 5 : 3), { width: width * 0.42 - 8, align: 'right' });
    y += rh;
  }
  doc.rect(x, top, width, y - top).lineWidth(0.6).strokeColor(COLORS.line).stroke();
  doc.fillColor(COLORS.ink);
  doc.y = y + 6;
}

export function heading(doc: Doc, text: string): void {
  ensureSpace(doc, 40);
  doc.moveDown(0.6);
  doc.font('B').fontSize(9.5).fillColor(COLORS.brand).text(text, PAGE.left, doc.y, { width: CONTENT_W });
  doc.moveDown(0.15);
  doc.font('R').fontSize(8.5).fillColor(COLORS.ink);
}

export function paragraph(doc: Doc, text: string, opts: { size?: number; color?: string; italic?: boolean } = {}): void {
  if (!text?.trim()) return;
  doc.font(opts.italic ? 'I' : 'R').fontSize(opts.size ?? 8.5).fillColor(opts.color ?? COLORS.ink);
  const h = doc.heightOfString(text, { width: CONTENT_W });
  ensureSpace(doc, Math.min(h, 120));
  doc.text(text, PAGE.left, doc.y, { width: CONTENT_W, lineGap: 1.5 });
}

/** Deux cadres de signature côte à côte. */
export function signatureBoxes(doc: Doc, left: { title: string; body?: string }, right: { title: string; body?: string; image?: Buffer | null }): void {
  const w = (CONTENT_W - 20) / 2, h = 95;
  ensureSpace(doc, h + 20);
  const y = doc.y + 10;
  [[left, PAGE.left], [right, PAGE.left + w + 20]].forEach(([b, x]) => {
    const box = b as { title: string; body?: string; image?: Buffer | null };
    doc.roundedRect(x as number, y, w, h, 4).lineWidth(0.8).strokeColor(COLORS.line).stroke();
    doc.font('B').fontSize(8.5).fillColor(COLORS.ink).text(box.title, (x as number) + 8, y + 7, { width: w - 16 });
    if (box.body) doc.font('R').fontSize(7.5).fillColor(COLORS.muted).text(box.body, (x as number) + 8, doc.y + 2, { width: w - 16 });
    if (box.image) { try { doc.image(box.image, (x as number) + 8, y + 40, { fit: [w - 16, 50] }); } catch { /* ignoré */ } }
  });
  doc.fillColor(COLORS.ink);
  doc.y = y + h + 6;
}

/** Pied de page légal + numérotation « Page x / n » sur toutes les pages. */
export function finalize(doc: Doc, c: Company, extraFooter?: string): Promise<Buffer> {
  const range = doc.bufferedPageRange();
  const legal = legalLine(c);
  const insurance = c.insurer_name ? `Assurance décennale : ${c.insurer_name}${c.insurance_policy ? `, contrat n° ${c.insurance_policy}` : ''}${c.insurance_coverage ? ` – ${c.insurance_coverage}` : ''}` : '';
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = PAGE.height - 48;
    doc.moveTo(PAGE.left, y - 4).lineTo(PAGE.left + CONTENT_W, y - 4).lineWidth(0.5).strokeColor(COLORS.line).stroke();
    doc.font('R').fontSize(6.8).fillColor(COLORS.muted);
    const text = [extraFooter, legal, insurance].filter(Boolean).join('\n');
    doc.text(text, PAGE.left, y, { width: CONTENT_W - 60, lineGap: 0.5 });
    doc.font('B').fontSize(7.5).text(`Page ${i + 1} / ${range.count}`, PAGE.left + CONTENT_W - 60, y, { width: 60, align: 'right' });
    doc.page.margins.bottom = bottom;
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}
