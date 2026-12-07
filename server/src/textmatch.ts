/** Rapprochement de libellés BTP (DPGF ↔ bibliothèque ↔ CCTP) et normalisation des unités. */

const STOP = new Set(('a au aux avec ce ces dans de des du en et la le les leur leurs l d par pour sur sous un une y compris ou ainsi que selon suivant ' +
  'type yc compris fourniture fournitures pose mise oeuvre travaux ouvrage ouvrages prestation prestations ensemble divers').split(' '));

export function norm(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, ' ').replace(/[^a-z0-9²³×x.,/ -]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Mots significatifs, avec racine grossière (pluriels) */
export function tokens(s: string): string[] {
  return norm(s).split(/[\s/,-]+/).filter((t) => t.length > 1 && !STOP.has(t)).map((t) => (t.length > 4 ? t.replace(/(s|x)$/, '') : t));
}

/** Similarité de Dice sur mots + bigrammes de caractères (robuste aux fautes et abréviations). */
export function similarity(a: string, b: string): number {
  const ta = new Set(tokens(a)), tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t) || [...tb].some((u) => (t.length >= 4 && u.startsWith(t)) || (u.length >= 4 && t.startsWith(u)))) inter++;
  const words = (2 * inter) / (ta.size + tb.size);
  const bg = (s: string) => { const n = norm(s).replace(/\s/g, ''); const r = new Set<string>(); for (let i = 0; i < n.length - 1; i++) r.add(n.slice(i, i + 2)); return r; };
  const ba = bg(a), bb = bg(b);
  let bi = 0; for (const x of ba) if (bb.has(x)) bi++;
  const chars = ba.size + bb.size ? (2 * bi) / (ba.size + bb.size) : 0;
  return Math.round((0.7 * words + 0.3 * chars) * 1000) / 1000;
}

const UNIT_MAP: Record<string, string> = {
  'm2': 'm²', 'm²': 'm²', 'm 2': 'm²', 'mq': 'm²',
  'm3': 'm³', 'm³': 'm³',
  'ml': 'ml', 'm.l': 'ml', 'mètre linéaire': 'ml', 'metre lineaire': 'ml', 'm': 'ml',
  'u': 'u', 'un': 'u', 'unite': 'u', 'unité': 'u', 'pce': 'u', 'pc': 'u', 'piece': 'u', 'pièce': 'u', 'nb': 'u', 'nbre': 'u', 'no': 'u',
  'ens': 'ens', 'ensemble': 'ens',
  'ft': 'ft', 'f': 'ft', 'fft': 'ft', 'forf': 'ft', 'forfait': 'ft', 'ff': 'ft',
  'kg': 'kg', 't': 't', 'tonne': 't', 'h': 'h', 'heure': 'h', 'j': 'j', 'jour': 'j', 'l': 'l', 'litre': 'l',
};

/** Unité DPGF → code interne ; `ambiguous` quand l'interprétation doit être vérifiée (ex. « m »). */
export function normalizeUnit(raw: string, known: Set<string>): { code: string | null; ambiguous: boolean } {
  const k = raw.normalize('NFC').trim().toLowerCase().replace(/\.$/, '');
  if (!k) return { code: null, ambiguous: false };
  if (known.has(raw.trim())) return { code: raw.trim(), ambiguous: false };
  const c = UNIT_MAP[k] ?? UNIT_MAP[k.normalize('NFD').replace(/[̀-ͯ]/g, '')];
  if (c && known.has(c)) return { code: c, ambiguous: k === 'm' };
  return { code: null, ambiguous: false };
}

/** Famille d'unité pour détecter les incohérences (surface vs longueur vs unité…) */
export function unitFamily(code: string | null): string {
  if (!code) return '';
  return ({ 'm²': 'surface', 'ml': 'longueur', 'm³': 'volume', u: 'nombre', ens: 'forfait', ft: 'forfait', kg: 'masse', t: 'masse', h: 'temps', j: 'temps', l: 'volume_liquide' } as Record<string, string>)[code] ?? code;
}

/** Nombre lu dans une cellule ou un texte français (« 1 234,50 »). */
export function parseNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/\s| |€/g, '').replace(/,(?=\d{1,4}$)/, '.').replace(/,/g, '');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}
