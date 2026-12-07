/** Lecture / écriture de tableaux Excel (.xlsx) et CSV pour les imports-exports. */
import ExcelJS from 'exceljs';
import { HttpError } from './app.js';

export type Row = Record<string, string> & { __row: string };
export type Sheets = Record<string, Row[]>;

/** « Prix unitaire HT (€) » → « prix_unitaire_ht » */
export function normKey(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\(.*?\)/g, '').replace(/[%€]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'boolean') return v ? 'oui' : 'non';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((r) => r.text).join('').trim();
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);   // formule : on lit le résultat
    if ('text' in v) return String(v.text).trim();                     // lien hypertexte
    if ('error' in v) return '';
  }
  return String(v).trim();
}

async function readXlsx(buf: Buffer): Promise<Sheets> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as unknown as ArrayBuffer); } catch { throw new HttpError(400, 'Fichier Excel illisible ou corrompu (format .xlsx attendu).'); }
  const out: Sheets = {};
  wb.eachSheet((ws) => {
    const header: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, col) => { header[col] = normKey(cellText(c.value)); });
    const rows: Row[] = [];
    ws.eachRow((r, n) => {
      if (n === 1) return;
      const rec: Row = { __row: String(n) } as Row;
      let empty = true;
      r.eachCell({ includeEmpty: false }, (c, col) => {
        const k = header[col];
        if (!k) return;
        const t = cellText(c.value);
        if (t !== '') empty = false;
        rec[k] = t;
      });
      if (!empty) rows.push(rec);
    });
    out[normKey(ws.name)] = rows;
  });
  return out;
}

function decodeText(buf: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); } catch {
    return new TextDecoder('windows-1252').decode(buf); // CSV enregistré par Excel français
  }
}

/** CSV avec guillemets ; séparateur « ; » (Excel FR) ou « , » détecté sur la 1re ligne. */
export function parseCsv(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export async function readTabular(buf: Buffer, filename: string): Promise<Sheets> {
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (/\.xlsx$/i.test(filename)) {
    if (!isZip) throw new HttpError(400, 'Ce fichier n\'est pas un vrai fichier .xlsx.');
    return readXlsx(buf);
  }
  if (/\.csv$/i.test(filename)) {
    if (isZip || buf.includes(0)) throw new HttpError(400, 'Ce fichier n\'est pas un CSV texte.');
    const lines = parseCsv(decodeText(buf));
    const header = (lines[0] ?? []).map(normKey);
    const rows: Row[] = lines.slice(1).map((l, i) => {
      const rec = { __row: String(i + 2) } as Row;
      header.forEach((h, j) => { if (h) rec[h] = (l[j] ?? '').trim(); });
      return rec;
    }).filter((r) => Object.entries(r).some(([k, v]) => k !== '__row' && v !== ''));
    return { csv: rows };
  }
  throw new HttpError(400, 'Format non pris en charge : utilisez un fichier .xlsx ou .csv.');
}

export interface SheetSpec { name: string; columns: { header: string; key: string; width?: number; note?: string; num?: boolean }[]; rows: Record<string, unknown>[] }

export async function writeXlsx(sheets: SheetSpec[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NIVARD BTP Gestion';
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = s.columns.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 16 }));
    s.columns.forEach((c, i) => { if (c.note) ws.getRow(1).getCell(i + 1).note = c.note; });
    const h = ws.getRow(1);
    h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
    const numeric = new Set(s.columns.filter((c) => c.num).map((c) => c.key));
    for (const r of s.rows) {
      // Colonnes numériques écrites en nombres Excel ; tout le reste en texte (SIRET, codes…), jamais en formule
      ws.addRow(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, numeric.has(k) && v !== null && v !== '' && v !== undefined ? Number(v) : v === null || v === undefined ? '' : String(v)])));
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
