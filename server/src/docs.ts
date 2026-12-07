/**
 * Analyse documentaire des pièces de marché (RC, CCTP, CCAP…).
 * Principe : extraction par règles explicites, avec citation de la pièce et de la page.
 * Toute information non trouvée est marquée « à vérifier » — rien n'est déduit ni inventé.
 * Les documents scannés (sans couche texte) sont signalés : pas d'OCR intégré.
 */
import JSZip from 'jszip';
import { extractText, getDocumentProxy } from 'unpdf';
import { HttpError } from './app.js';

export interface Extracted { pages: string[]; status: 'ok' | 'vide' | 'non_supporte' }

function decodeXml(s: string) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
}

export async function extractPages(buf: Buffer, mime: string): Promise<Extracted> {
  if (mime === 'application/pdf') {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = (text as string[]).map((t) => t.replace(/ /g, ' '));
      const chars = pages.join('').replace(/\s/g, '').length;
      return { pages, status: chars < 40 * Math.max(1, pages.length) && chars < 200 ? 'vide' : 'ok' };
    } catch { throw new HttpError(400, 'PDF illisible ou protégé.'); }
  }
  if (mime === 'application/zip') {
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(buf); } catch { throw new HttpError(400, 'Archive illisible.'); }
    const docXml = zip.file('word/document.xml');
    if (!docXml) return { pages: [], status: 'non_supporte' };
    const xml = await docXml.async('string');
    const pagesXml = xml.split(/<w:br [^>]*w:type="page"[^>]*\/>|<w:lastRenderedPageBreak\/>/);
    const pages = pagesXml.map((p) => decodeXml(p.replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, '\t').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n'));
    return { pages, status: pages.join('').trim().length ? 'ok' : 'vide' };
  }
  return { pages: [], status: 'non_supporte' };
}

// ---------------------------------------------------------------- CCTP

export interface CctpArticle { number: string; title: string; body: string; page: number; facts: Record<string, string[]> }

const HEAD_RE = /^\s*(?:art(?:icle)?\.?\s*)?((?:\d{1,2}\.){1,5}\d{0,2}|\d{1,2})\s*[-–.)]?\s+([A-ZÀ-ÖØ-Ý][^\n]{2,150})$/;
const FACT_RULES: Record<string, RegExp> = {
  materiaux: /(\bmarque\b|\btype\b|r[ée]f[ée]rence|ou (techniquement )?[ée]quivalent|classement|\bupec\b|\bnf\b|\bdtu\b|[ée]paisseur|format|teinte|finition|grammage|densit[ée])/i,
  performances: /(\br\s?=|\buw\b|\bu\s?=|lambda|\bλ|\bdb\b|r[ée]action au feu|r[ée]sistance au feu|\bei\s?\d|\bm[0-4]\b|\ba\+|pv d'essai|classe d'usage|perm[ée]abilit)/i,
  contraintes: /(site occup|en milieu occup|horaire|nuisance|bruit|poussi[èe]re|amiante|plomb|protection|s[ée]curit[ée]|acc[èe]s|vacances scolaires|week-?end|travail de nuit|coactivit|ppsps|plan de pr[ée]vention|phasage)/i,
  exclusions: /(non compris|exclu|hors (lot|march[ée])|à la charge (du|de l)|par (un )?autre lot|ne fait pas partie|n'est pas compris|sans objet)/i,
};
const UNIT_MENTION = /(?:^|\s)(?:au|à l'|à la|par|en)\s+(m²|m2|ml|m\.l\.|mètre linéaire|m3|m³|unité|forfait|kg|tonne)(?=[\s.,;:)]|$)/i;

function sentences(t: string): string[] {
  return t.replace(/\s+/g, ' ').split(/(?<=[.;!?])\s+(?=[A-ZÀ-Ý•\-–])/).map((s) => s.trim()).filter((s) => s.length > 8);
}

export function articleFacts(body: string) {
  const out: Record<string, string[]> = { materiaux: [], performances: [], contraintes: [], exclusions: [] };
  for (const s of sentences(body)) for (const [k, re] of Object.entries(FACT_RULES)) if (re.test(s) && out[k].length < 8) out[k].push(s.slice(0, 300));
  const u = UNIT_MENTION.exec(body);
  if (u) out.unite = [u[1]];
  return out;
}

export function splitCctp(pages: string[]): CctpArticle[] {
  const arts: CctpArticle[] = [];
  let cur: CctpArticle | null = null;
  pages.forEach((p, pi) => {
    for (const raw of p.split(/\n/)) {
      const line = raw.trim();
      if (!line) { if (cur) cur.body += '\n'; continue; }
      const m = HEAD_RE.exec(line);
      const looksHeading = m && !/[,;]$/.test(line) && line.length < 170 && !/^\d+([.,]\d+)?\s?(m|cm|mm|kg|%|€)\b/i.test(line);
      if (m && looksHeading) {
        if (cur) arts.push(cur);
        cur = { number: m[1].replace(/\.$/, ''), title: m[2].trim(), body: '', page: pi + 1, facts: {} };
      } else if (cur) cur.body += line + ' ';
    }
  });
  if (cur) arts.push(cur);
  return arts.map((a) => ({ ...a, body: a.body.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim(), facts: articleFacts(a.body) }));
}

// ---------------------------------------------------------------- RC / CCAP

export interface Finding { value: string | null; page: number | null; excerpt: string | null; status: 'trouve' | 'a_verifier' }
const notFound = (): Finding => ({ value: null, page: null, excerpt: null, status: 'a_verifier' });

function findFirst(pages: string[], re: RegExp, pick: (m: RegExpExecArray) => string = (m) => m[0]): Finding {
  for (const [i, p] of pages.entries()) {
    const t = p.replace(/\s+/g, ' ');
    const m = re.exec(t);
    if (m) {
      const start = Math.max(0, m.index - 60);
      return { value: pick(m).trim(), page: i + 1, excerpt: t.slice(start, m.index + m[0].length + 60).trim(), status: 'trouve' };
    }
  }
  return notFound();
}

function findAll(pages: string[], re: RegExp, pick: (m: RegExpExecArray) => string, max = 20): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  pages.forEach((p, i) => {
    const t = p.replace(/\s+/g, ' ');
    const r = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let m: RegExpExecArray | null;
    while ((m = r.exec(t)) && out.length < max) {
      const v = pick(m).trim();
      if (seen.has(v.toLowerCase())) continue;
      seen.add(v.toLowerCase());
      out.push({ value: v, page: i + 1, excerpt: t.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).trim(), status: 'trouve' });
    }
  });
  return out;
}

const MONTHS: Record<string, string> = { janvier: '01', fevrier: '02', février: '02', mars: '03', avril: '04', mai: '05', juin: '06', juillet: '07', aout: '08', août: '08', septembre: '09', octobre: '10', novembre: '11', decembre: '12', décembre: '12' };

/** Date limite de remise : « date limite … : 15/11/2026 à 12h00 » ou « 15 novembre 2026 à 12 h ». Renvoie ISO si trouvée. */
export function findDeadline(pages: string[]): Finding & { iso?: string } {
  const ctx = /(date (et heure )?limite[^.:]{0,80}|remise des (offres|plis)[^.:]{0,60}|r[ée]ception des (offres|plis)[^.:]{0,60})[:\s-]*(le\s*)?/i;
  const d1 = /(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?:\s*(?:à|a)\s*(\d{1,2})\s*[h:]\s*(\d{2})?)?/i;
  const d2 = /(\d{1,2})(?:er)?\s+(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)\s+(\d{4})(?:\s*(?:à|a)\s*(\d{1,2})\s*[h:]\s*(\d{2})?)?/i;
  for (const [i, p] of pages.entries()) {
    const t = p.replace(/\s+/g, ' ');
    const c = new RegExp(ctx.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = c.exec(t))) {
      const after = t.slice(m.index, m.index + m[0].length + 80);
      const a = d1.exec(after) ?? d2.exec(after);
      if (!a) continue;
      const day = a[1].padStart(2, '0');
      const month = /\d/.test(a[2]) ? a[2].padStart(2, '0') : MONTHS[a[2].toLowerCase().normalize('NFC')] ?? MONTHS[a[2].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')];
      const iso = `${a[3]}-${month}-${day}T${(a[4] ?? '12').padStart(2, '0')}:${a[5] ?? '00'}:00`;
      return { value: `${day}/${month}/${a[3]}${a[4] ? ` à ${a[4]}h${a[5] ?? '00'}` : ' (heure à vérifier)'}`, page: i + 1, excerpt: after.trim(), status: a[4] ? 'trouve' : 'a_verifier', iso };
    }
  }
  return notFound();
}

const ADMIN_DOCS: [string, RegExp][] = [
  ['DC1 (lettre de candidature)', /\bdc ?1\b/i], ['DC2 (déclaration du candidat)', /\bdc ?2\b/i], ['DC4 (sous-traitance)', /\bdc ?4\b/i], ['DUME', /\bdume\b/i],
  ['Extrait Kbis', /\bk ?bis\b/i], ['Attestation URSSAF / de vigilance', /(urssaf|attestation de vigilance)/i], ['Attestation de régularité fiscale', /(r[ée]gularit[ée] fiscale|attestation fiscale)/i],
  ['Attestation d\'assurance décennale', /(d[ée]cennale)/i], ['Attestation responsabilité civile', /(responsabilit[ée] civile|rc pro)/i], ['Certificat Qualibat / qualifications', /(qualibat|qualifelec|certificat de qualification)/i],
  ['Références de travaux similaires', /(r[ée]f[ée]rences? (de travaux|similaires|d'op[ée]rations))/i], ['Mémoire technique', /(m[ée]moire technique|m[ée]moire justificatif)/i],
  ['Acte d\'engagement', /(acte d'engagement|\bae\b)/i], ['RIB', /\brib\b|relev[ée] d'identit[ée] bancaire/i], ['Pouvoir / délégation de signature', /(pouvoir|d[ée]l[ée]gation) de signature/i],
  ['Attestation de visite', /(attestation|certificat) de visite/i], ['Planning prévisionnel', /planning (pr[ée]visionnel|d'ex[ée]cution)/i], ['DPGF / BPU / DQE complété', /\b(dpgf|bpu|dqe)\b/i],
];

/** Lots / métiers généralement hors du périmètre d'une entreprise TCE de 5 à 7 personnes (à adapter). */
const OUT_OF_SCOPE: [string, RegExp][] = [
  ['Désamiantage / retrait d\'amiante', /(d[ée]samiantage|retrait (d'|de l')amiante|sous-section 3)/i], ['Ascenseur', /ascenseur|monte-charge/i],
  ['CVC / chauffage / ventilation', /(chauffage|ventilation|climatisation|\bcvc\b|\bvmc\b|pompe [àa] chaleur)/i], ['Charpente', /charpente/i], ['Couverture', /\bcouverture\b|zinguerie/i],
  ['VRD / voirie', /(\bvrd\b|voirie|assainissement ext[ée]rieur|enrob[ée])/i], ['Espaces verts', /espaces verts|paysag/i], ['Serrurerie / métallerie', /(serrurerie|m[ée]tallerie)/i],
  ['Sécurité incendie (SSI) / courants faibles', /(\bssi\b|syst[èe]me de s[ée]curit[ée] incendie|courants faibles|contr[ôo]le d'acc[èe]s)/i], ['Désenfumage', /d[ée]senfumage/i],
];

export function analyzeConsultation(pages: string[]) {
  const deadline = findDeadline(pages);
  const visit = findFirst(pages, /visite[^.]{0,120}?(obligatoire|facultative|conseill[ée]e|recommand[ée]e|pas de visite)/i, (m) => m[1].toLowerCase().startsWith('obligatoire') ? 'Obligatoire' : m[1].toLowerCase().startsWith('pas') ? 'Pas de visite' : m[1][0].toUpperCase() + m[1].slice(1));
  const criteria = findAll(pages, /(prix(?: des prestations)?|valeur technique|d[ée]lai(?:s)?(?: d'ex[ée]cution)?|performances? environnementales?|m[ée]thodologie|qualit[ée] (?:technique|des prestations)|insertion)[^.%\d]{0,60}?(\d{1,3})\s?(%|points?)/i, (m) => `${m[1].trim()} : ${m[2]} ${m[3].startsWith('%') ? '%' : 'points'}`);
  const docs = ADMIN_DOCS.map(([label, re]) => ({ label, ...findFirst(pages, re) }));
  const references = findFirst(pages, /r[ée]f[ée]rences?[^.]{0,160}(similaires|exig[ée]es|demand[ée]es|de moins de \d+ ans|des \d+ derni[èe]res ann[ée]es)[^.]{0,80}/i);
  const qualifications = findAll(pages, /\b(qualibat|qualifelec|rge|iso ?\d{4,5}|mase)\b[^.]{0,80}/i, (m) => m[0], 10);
  const insurance = findFirst(pages, /assurance[^.]{0,30}(d[ée]cennale|responsabilit[ée] civile)[^.]{0,120}/i);
  const execDelay = findFirst(pages, /d[ée]lai (d'ex[ée]cution|global|des travaux|de r[ée]alisation)[^.]{0,140}/i);
  const penalties = findFirst(pages, /p[ée]nalit[ée]s?[^.]{0,220}/i);
  const retention = findFirst(pages, /retenue de garantie[^.]{0,140}/i);
  const payment = findFirst(pages, /(d[ée]lai (global )?de paiement[^.]{0,80}?\d+\s?jours|paiement[^.]{0,60}?\d+\s?jours)/i);
  const advance = findFirst(pages, /avance[^.]{0,120}?\d+\s?%/i);
  const variants = findFirst(pages, /variantes?[^.]{0,100}(autoris[ée]es|interdites|ne sont pas autoris[ée]es|accept[ée]es|admises|pas admises)/i);
  const constraints = findAll(pages, /(site occup[ée]|en milieu occup[ée]|maintien (de l'|d')activit[ée]|vacances scolaires|travaux de nuit|horaires? (de travail|d'intervention)[^.]{0,60}|amiante|plomb|coactivit[ée])/i, (m) => m[0], 12);
  const scope = OUT_OF_SCOPE.map(([label, re]) => ({ label, ...findFirst(pages, re) })).filter((x) => x.status === 'trouve');
  const object = findFirst(pages, /(objet (de la consultation|du march[ée])|la (pr[ée]sente )?consultation (porte sur|a pour objet))[\s:]*([^.]{10,250})/i, (m) => m[5] ?? m[0]);
  return { object, deadline, visit, criteria, documents: docs, references, qualifications, insurance, execution_delay: execDelay, penalties, retention, payment, advance, variants, constraints, out_of_scope: scope };
}

/** Matrice de conformité / checklist avant dépôt, à partir de l'analyse. */
export function buildChecklist(a: ReturnType<typeof analyzeConsultation> | null) {
  const items: { key: string; label: string; source: string | null; required: boolean }[] = [
    { key: 'deadline', label: 'Date et heure limite de remise vérifiées', source: a?.deadline.page ? `RC p.${a.deadline.page}` : null, required: true },
    { key: 'visit', label: a?.visit.value === 'Obligatoire' ? 'Visite obligatoire effectuée (attestation)' : 'Visite : modalités vérifiées', source: a?.visit.page ? `p.${a.visit.page}` : null, required: a?.visit.value === 'Obligatoire' },
    { key: 'dpgf', label: 'DPGF / BPU complété, totaux contrôlés', source: null, required: true },
    { key: 'memoire', label: 'Mémoire technique adapté et relu', source: null, required: true },
    { key: 'ae', label: 'Acte d\'engagement complété et signé par une personne habilitée', source: null, required: true },
  ];
  for (const d of a?.documents ?? []) if (d.status === 'trouve') items.push({ key: `doc:${d.label}`, label: d.label, source: `p.${d.page}`, required: true });
  items.push({ key: 'signature', label: 'Signature électronique valide (si exigée)', source: null, required: false });
  items.push({ key: 'depot', label: 'Dépôt sur la plateforme et accusé de réception conservé', source: null, required: true });
  return items;
}
