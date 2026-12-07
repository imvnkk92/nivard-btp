/**
 * DPGF / BPU / DQE Excel :
 *  - détection de la ligne d'en-tête et des colonnes (désignation, unité, quantité, PU, total, n° d'article) ;
 *  - classement des lignes (titre, ouvrage, total, texte) ;
 *  - rapprochement avec la bibliothèque NIVARD (proposition, jamais imposée) ;
 *  - export d'une COPIE complétée : seuls les PU (et totaux vides) sont écrits, formules et feuilles conservées.
 */
import ExcelJS from 'exceljs';
import { Decimal } from 'decimal.js';
import { HttpError } from './app.js';
import type { Db, Tx } from './db.js';
import { similarity, normalizeUnit, unitFamily, parseNumber, norm } from './textmatch.js';

export type Role = 'code' | 'designation' | 'unit' | 'quantity' | 'unit_price' | 'total';
export interface SheetMeta { name: string; header_row: number; columns: Partial<Record<Role, number>> }
export interface ParsedLine {
  sheet_name: string; row_number: number; kind: 'section' | 'item' | 'total' | 'text'; level: number; code: string; designation: string;
  unit_raw: string; unit_code: string | null; unit_ambiguous: boolean; quantity_source: number | null; source_unit_price: number | null; source_total: number | null;
}

const ROLE_TESTS: [Role, RegExp][] = [
  ['unit_price', /(prix unitaire|^p\.?\s?u\.?\b|^pu\b|pu ht|prix u\b|prix unit)/],
  ['total', /(montant|^total|prix total|prix global|total ht)/],
  ['quantity', /(quantite|^qte|^qt\b|^quant|^q\b)/],
  ['unit', /^(u|un|unit|unite|unites|u\.)$|^unite/],
  ['designation', /(designation|libelle|description|nature des (travaux|ouvrages)|intitule|ouvrage|prestation)/],
  ['code', /^(n°|no\b|n\b|num|numero|art|article|code|ref|reference|poste|item|repere|rep\b|index)/],
];

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && 'richText' in v) return v.richText.map((r) => r.text).join('');
  if (typeof v === 'object' && 'result' in v) return v.result === undefined || v.result === null ? '' : String(v.result);
  if (typeof v === 'object' && 'text' in v) return String(v.text);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object' && 'error' in v) return '';
  return String(v);
}
function cellNumber(v: ExcelJS.CellValue): number | null {
  if (typeof v === 'object' && v !== null && 'result' in v) return parseNumber(v.result as unknown);
  return parseNumber(typeof v === 'object' && v !== null && 'richText' in v ? cellText(v) : v);
}

export function detectHeader(ws: ExcelJS.Worksheet): SheetMeta | null {
  let best: SheetMeta | null = null, bestScore = 0;
  const maxRow = Math.min(ws.rowCount, 40);
  for (let r = 1; r <= maxRow; r++) {
    const cols: Partial<Record<Role, number>> = {};
    ws.getRow(r).eachCell({ includeEmpty: false }, (cell, c) => {
      const t = norm(cellText(cell.value));
      if (!t || t.length > 60) return;
      for (const [role, re] of ROLE_TESTS) if (!cols[role] && re.test(t)) { cols[role] = c; break; }
    });
    const score = Object.keys(cols).length + (cols.designation ? 2 : 0);
    if (cols.designation && (cols.quantity || cols.unit) && score > bestScore) { best = { name: ws.name, header_row: r, columns: cols }; bestScore = score; }
  }
  return best;
}

const TOTAL_RE = /^(sous[- ]?total|total|montant total|total general|total ht|total ttc|tva|montant tva|montant ttc|report|a reporter)\b/;

export async function parseWorkbook(buf: Buffer, knownUnits: Set<string>): Promise<{ sheets: SheetMeta[]; lines: ParsedLine[]; ignored: string[] }> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as unknown as ArrayBuffer); } catch { throw new HttpError(400, 'Fichier Excel illisible (format .xlsx attendu).'); }
  const sheets: SheetMeta[] = [], lines: ParsedLine[] = [], ignored: string[] = [];
  wb.eachSheet((ws) => {
    const meta = detectHeader(ws);
    if (!meta) { ignored.push(ws.name); return; }
    sheets.push(meta);
    const c = meta.columns;
    for (let r = meta.header_row + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const get = (role: Role) => (c[role] ? row.getCell(c[role]!).value : null);
      const designation = cellText(get('designation')).replace(/\s+/g, ' ').trim();
      const code = cellText(get('code')).trim();
      const unitRaw = cellText(get('unit')).trim();
      const qty = cellNumber(get('quantity'));
      const pu = cellNumber(get('unit_price'));
      const total = cellNumber(get('total'));
      if (!designation && !code && !unitRaw && qty === null) continue;
      const nd = norm(designation);
      let kind: ParsedLine['kind'];
      if (TOTAL_RE.test(nd) && !unitRaw) kind = 'total';
      else if (unitRaw || qty !== null) kind = 'item';
      else if (designation.length > 160 || (!code && /[.:]$/.test(designation) && designation.length > 60)) kind = 'text';
      else kind = 'section';
      const u = normalizeUnit(unitRaw, knownUnits);
      const depth = code ? code.split(/[.\-]/).filter(Boolean).length : 1;
      lines.push({ sheet_name: ws.name, row_number: r, kind, level: kind === 'section' ? (depth <= 1 ? 1 : 2) : 1, code, designation: designation || code,
        unit_raw: unitRaw, unit_code: u.code, unit_ambiguous: u.ambiguous, quantity_source: qty, source_unit_price: pu, source_total: total });
    }
  });
  if (!sheets.length) throw new HttpError(400, 'Aucun tableau de prix reconnu : il faut une ligne d\'en-tête avec au moins « Désignation » et « Quantité » ou « Unité ».');
  return { sheets, lines, ignored };
}

export interface LibItem { id: string; code: string; designation: string; family: string; unit_code: string; calc_prix_vente: string; public_price_ht: string | null; calc_prix_revient: string; reliability: string }

export function suggest(line: { designation: string; unit_code: string | null }, items: LibItem[], n = 3) {
  const fam = unitFamily(line.unit_code);
  return items.map((it) => {
    let s = similarity(line.designation, `${it.designation} ${it.family}`);
    const sameUnit = !line.unit_code || unitFamily(it.unit_code) === fam;
    s = sameUnit ? Math.min(1, s + 0.08) : s * 0.6;
    return { id: it.id, code: it.code, designation: it.designation, unit_code: it.unit_code, score: Math.round(s * 1000) / 1000, same_unit: sameUnit };
  }).filter((x) => x.score >= 0.2).sort((a, b) => b.score - a.score).slice(0, n);
}

export const AUTO_THRESHOLD = 0.5;

export function lineAlerts(l: { kind: string; unit_raw: string; unit_code: string | null; quantity: string | null; unit_price: string | null; unit_cost: string | null;
  source_unit_price: string | null; source_total: string | null; quantity_source: string | null; price_unit_code?: string | null; unit_ambiguous?: boolean; validated: boolean }): string[] {
  if (l.kind !== 'item') return [];
  const a: string[] = [];
  if (l.unit_price === null) a.push('sans_prix');
  if (l.quantity === null) a.push('quantite_absente');
  else if (Number(l.quantity) === 0) a.push('quantite_nulle');
  if (l.unit_raw && !l.unit_code) a.push('unite_inconnue');
  if (l.unit_ambiguous) a.push('unite_a_verifier');
  if (l.price_unit_code && l.unit_code && unitFamily(l.price_unit_code) !== unitFamily(l.unit_code)) a.push('unite_differente');
  if (l.unit_price !== null && l.unit_cost !== null && Number(l.unit_price) < Number(l.unit_cost)) a.push('prix_sous_cout');
  if (l.source_total !== null && l.source_unit_price !== null && l.quantity_source !== null &&
      Math.abs(Number(l.quantity_source) * Number(l.source_unit_price) - Number(l.source_total)) > 0.05) a.push('total_incoherent');
  if (l.quantity !== null && l.quantity_source !== null && Number(l.quantity) !== Number(l.quantity_source)) a.push('quantite_modifiee');
  if (!l.validated) a.push('non_valide');
  return a;
}

export const ALERT_LABELS: Record<string, string> = {
  sans_prix: 'Sans prix', quantite_absente: 'Quantité absente', quantite_nulle: 'Quantité nulle', unite_inconnue: 'Unité inconnue', unite_a_verifier: 'Unité à vérifier (m = ml ?)',
  unite_differente: 'Unité différente de l\'ouvrage', prix_sous_cout: 'Prix sous le coût de revient', total_incoherent: 'Total du fichier incohérent', quantite_modifiee: 'Quantité modifiée',
  non_valide: 'Non validée', sans_cctp: 'Non décrit au CCTP',
};

const colLetter = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

/**
 * Copie complétée : écrit les PU (et le total quand la cellule est vide ou une valeur fixe) ;
 * une cellule total contenant déjà une formule est conservée. Recalcul complet à l'ouverture.
 */
export async function buildCompleted(original: Buffer, sheets: SheetMeta[], lines: { sheet_name: string; row_number: number; kind: string; quantity: string | null; quantity_source: string | null; unit_price: string | null }[]): Promise<{ buffer: Buffer; total: string }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(original as unknown as ArrayBuffer);
  let total = new Decimal(0);
  const bySheet = new Map(sheets.map((s) => [s.name, s]));
  for (const l of lines) {
    if (l.kind !== 'item' || l.unit_price === null) continue;
    const meta = bySheet.get(l.sheet_name);
    const ws = wb.getWorksheet(l.sheet_name);
    if (!meta || !ws || !meta.columns.unit_price) continue;
    const pu = Number(l.unit_price);
    const puCell = ws.getCell(l.row_number, meta.columns.unit_price);
    if (puCell.formula) continue; // PU calculé par le maître d'ouvrage : on ne touche pas
    puCell.value = pu;
    const q = l.quantity ?? l.quantity_source;
    if (meta.columns.quantity && l.quantity !== null && l.quantity_source !== null && Number(l.quantity) !== Number(l.quantity_source)) {
      // Quantité corrigée : le fichier du maître d'ouvrage conserve SA quantité ; l'écart est signalé dans le tableau de contrôle.
    }
    if (q !== null) total = total.plus(new Decimal(q).mul(pu).toDecimalPlaces(2));
    if (meta.columns.total) {
      const tc = ws.getCell(l.row_number, meta.columns.total);
      if (!tc.formula && meta.columns.quantity) {
        const ref = `${colLetter(meta.columns.quantity)}${l.row_number}*${colLetter(meta.columns.unit_price)}${l.row_number}`;
        tc.value = { formula: ref, result: q !== null ? Number(new Decimal(q).mul(pu).toDecimalPlaces(2)) : 0 } as ExcelJS.CellFormulaValue;
      }
    }
  }
  wb.calcProperties.fullCalcOnLoad = true;
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), total: total.toFixed(2) };
}

export async function loadLibrary(db: Db | Tx): Promise<LibItem[]> {
  return (await db.query(`SELECT id, code, designation, family, unit_code, calc_prix_vente, public_price_ht, calc_prix_revient, reliability FROM price_item WHERE NOT is_archived`)).rows;
}
