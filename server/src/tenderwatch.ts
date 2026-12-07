/**
 * Veille des appels d'offres : connecteurs indépendants → annonces normalisées →
 * filtrage selon les profils de veille → dédoublonnage / historique → score expliqué.
 * Le score mesure l'ADÉQUATION avec NIVARD, ce n'est pas une probabilité de gagner.
 */
import type { Db } from './db.js';
import { similarity, norm } from './textmatch.js';

export interface Notice {
  source: string; source_id: string; title: string; buyer: string; buyer_type: string; publication_date: string | null; deadline: string | null;
  departments: string[]; cpv: string[]; descriptors: string[]; amount: number | null; procedure: string; notice_kind: string; market_type: string; url: string; raw: unknown;
}
export interface ConnectorResult { status: 'connecte' | 'erreur_temporaire' | 'acces_non_disponible'; notices: Notice[]; error?: string; fetched: number }
export type Fetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>;

// ---------------------------------------------------------------- Connecteur BOAMP (open data DILA / Opendatasoft)
const pick = (r: Record<string, unknown>, keys: string[]): unknown => { for (const k of keys) if (r[k] !== undefined && r[k] !== null && r[k] !== '') return r[k]; return undefined; };
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v === undefined || v === null || v === '' ? [] : String(v).split(/[,;|]/).map((s) => s.trim()).filter(Boolean));
const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));

export function normalizeBoamp(r: Record<string, unknown>): Notice | null {
  const id = str(pick(r, ['idweb', 'id', 'numero_avis', 'reference']));
  const title = str(pick(r, ['objet', 'intitule', 'titre', 'objet_marche']));
  if (!id || !title) return null;
  const amountRaw = pick(r, ['montant', 'valeur_estimee', 'montant_estime']);
  const deadline = str(pick(r, ['datelimitereponse', 'date_limite_reponse', 'date_limite', 'datefindiffusion']));
  return {
    source: 'boamp', source_id: id, title: title.replace(/\s+/g, ' ').trim(),
    buyer: str(pick(r, ['nomacheteur', 'nom_acheteur', 'acheteur', 'organisme'])),
    buyer_type: str(pick(r, ['type_acheteur', 'categorie_acheteur'])),
    publication_date: str(pick(r, ['dateparution', 'date_parution', 'datepublication'])).slice(0, 10) || null,
    deadline: deadline || null,
    departments: arr(pick(r, ['code_departement', 'code_departement_prestation', 'departement'])).map((d) => d.padStart(2, '0').slice(0, 3)),
    cpv: arr(pick(r, ['code_cpv', 'cpv', 'cpv_code'])).map((c) => c.replace(/\D/g, '').slice(0, 8)),
    descriptors: arr(pick(r, ['descripteur_libelle', 'descripteurs', 'descripteur'])),
    amount: amountRaw === undefined ? null : Number(String(amountRaw).replace(/[^\d.]/g, '')) || null,
    procedure: str(pick(r, ['procedure_libelle', 'type_procedure', 'procedure'])),
    notice_kind: str(pick(r, ['nature_libelle', 'nature', 'type_avis', 'nature_categorise_libelle'])),
    market_type: arr(pick(r, ['type_marche', 'type_marche_facette', 'famille_libelle', 'famille'])).join(' '),
    url: str(pick(r, ['url_avis', 'url'])) || `https://www.boamp.fr/pages/avis/?q=idweb:${encodeURIComponent(id)}`,
    raw: r,
  };
}

export async function fetchBoamp(config: { base_url: string; page_size?: number; days_back?: number; max_records?: number }, fetcher: Fetcher, today = new Date()): Promise<ConnectorResult> {
  const since = new Date(today.getTime() - (config.days_back ?? 15) * 86400000).toISOString().slice(0, 10);
  const size = Math.min(config.page_size ?? 100, 100), max = config.max_records ?? 500;
  const notices: Notice[] = [];
  let fetched = 0, withWhere = true;
  for (let offset = 0; offset < max; offset += size) {
    const params = new URLSearchParams({ limit: String(size), offset: String(offset) });
    if (withWhere) { params.set('where', `dateparution >= date'${since}'`); params.set('order_by', 'dateparution desc'); }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    let res;
    try { res = await fetcher(`${config.base_url}?${params}`, { signal: ctrl.signal }); }
    catch (e) { clearTimeout(timer); return { status: 'erreur_temporaire', notices, fetched, error: `Connexion impossible au BOAMP (${(e as Error).name === 'AbortError' ? 'délai dépassé' : (e as Error).message}). Vérifiez l'accès Internet.` }; }
    clearTimeout(timer);
    if (res.status === 400 && withWhere && offset === 0) { withWhere = false; offset -= size; continue; } // filtre refusé (champ renommé) : repli sans filtre serveur
    if (res.status === 429) return { status: 'erreur_temporaire', notices, fetched, error: 'Quota de requêtes BOAMP atteint : réessayez plus tard.' };
    if (!res.ok) return { status: 'erreur_temporaire', notices, fetched, error: `Réponse BOAMP inattendue (HTTP ${res.status}).` };
    let body: { results?: unknown[]; records?: { record?: { fields?: unknown }; fields?: unknown }[] };
    try { body = await res.json() as typeof body; } catch { return { status: 'erreur_temporaire', notices, fetched, error: 'Réponse BOAMP illisible.' }; }
    const rows = (body.results ?? body.records?.map((x) => x.record?.fields ?? x.fields) ?? []) as Record<string, unknown>[];
    fetched += rows.length;
    for (const r of rows) { const n = normalizeBoamp(r); if (n) notices.push(n); }
    if (rows.length < size) break;
  }
  return { status: 'connecte', notices, fetched };
}

// ---------------------------------------------------------------- Filtrage par profil de veille
export interface Watch { id: string; name: string; keywords: string[]; exclude_words: string[]; departments: string[]; cpv: string[]; min_amount: string | null; max_amount: string | null }

export function matchesWatch(n: Notice, w: Watch, now = new Date()): { ok: boolean; reasons: string[] } {
  const text = norm(`${n.title} ${n.descriptors.join(' ')}`);
  const reasons: string[] = [];
  if (n.market_type && !/travaux/i.test(n.market_type)) return { ok: false, reasons: ['Pas un marché de travaux'] };
  if (n.deadline && new Date(n.deadline) < now) return { ok: false, reasons: ['Date limite dépassée'] };
  if (/(attribution|r[ée]sultat)/i.test(n.notice_kind)) return { ok: false, reasons: ['Avis d\'attribution (marché déjà attribué)'] };
  if (w.exclude_words.some((x) => text.includes(norm(x)))) return { ok: false, reasons: ['Mot exclu'] };
  if (w.departments.length && n.departments.length && !n.departments.some((d) => w.departments.includes(d))) return { ok: false, reasons: ['Hors zone'] };
  const kw = w.keywords.filter((k) => text.includes(norm(k)));
  const cpv = n.cpv.filter((c) => w.cpv.some((x) => c.startsWith(x.slice(0, 5))));
  if ((w.keywords.length || w.cpv.length) && !kw.length && !cpv.length) return { ok: false, reasons: ['Aucun mot-clé ni code CPV correspondant'] };
  if (n.amount !== null && ((w.min_amount && n.amount < Number(w.min_amount)) || (w.max_amount && n.amount > Number(w.max_amount)))) return { ok: false, reasons: ['Montant hors fourchette'] };
  if (kw.length) reasons.push(`Mots-clés : ${kw.join(', ')}`);
  if (cpv.length) reasons.push(`CPV : ${cpv.join(', ')}`);
  return { ok: true, reasons };
}

// ---------------------------------------------------------------- Score expliqué (0–100)
const TRADE_WORDS: Record<string, string[]> = {
  GO: ['maconnerie', 'gros oeuvre', 'beton', 'dalle', 'chape', 'demolition'], PEIN: ['peinture', 'ravalement', 'revetement mural'], CARR: ['carrelage', 'faience'],
  PLOM: ['plomberie', 'sanitaire'], ELEC: ['electricite', 'eclairage'], MENU: ['menuiserie', 'porte', 'fenetre'], CLOI: ['platrerie', 'cloison', 'doublage', 'faux plafond'],
  SOLS: ['revetement de sol', 'sol souple'], ETAN: ['etancheite', 'isolation'], RENO: ['renovation', 'rehabilitation', 'remise en etat', 'restructuration', 'amenagement'],
};
const OUT_OF_SCOPE = ['desamiantage', 'amiante', 'ascenseur', 'chauffage', 'ventilation', 'climatisation', 'cvc', 'charpente', 'couverture', 'voirie', 'vrd', 'espaces verts', 'serrurerie', 'metallerie', 'ssi', 'desenfumage'];
const PRIORITY_DEPTS = ['92', '75', '93', '95'];
const IDF = ['75', '77', '78', '91', '92', '93', '94', '95'];

export interface ScoreContext { references: { trades: string[] }[]; qualifications: string; minAmount: number | null; maxAmount: number | null }
export interface ScoreLine { criterion: string; points: number; max: number; reason: string }

export function scoreNotice(n: Notice, ctx: ScoreContext, now = new Date()): { score: number; details: ScoreLine[] } {
  const text = norm(`${n.title} ${n.descriptors.join(' ')}`);
  const d: ScoreLine[] = [];
  const trades = Object.entries(TRADE_WORDS).filter(([, w]) => w.some((x) => text.includes(x))).map(([k]) => k);
  const core = trades.filter((t) => t !== 'RENO');
  d.push({ criterion: 'Corps d\'état maîtrisés', max: 35, points: core.length ? 35 : trades.length ? 25 : 0,
    reason: core.length ? `Métiers NIVARD reconnus : ${core.join(', ')}` : trades.length ? 'Travaux de rénovation générale (métiers à préciser dans le dossier)' : 'Aucun métier NIVARD identifié dans l\'intitulé' });
  const dep = n.departments[0];
  d.push({ criterion: 'Localisation', max: 20, points: !dep ? 10 : PRIORITY_DEPTS.includes(dep) ? 20 : IDF.includes(dep) ? 15 : 0,
    reason: !dep ? 'Département non indiqué : à vérifier' : PRIORITY_DEPTS.includes(dep) ? `Département ${dep} (proximité)` : IDF.includes(dep) ? `Département ${dep} (Île-de-France)` : `Département ${dep} hors Île-de-France` });
  const a = n.amount;
  d.push({ criterion: 'Montant estimé', max: 15, points: a === null ? 7 : (ctx.minAmount !== null && a < ctx.minAmount) || (ctx.maxAmount !== null && a > ctx.maxAmount) ? 0 : 15,
    reason: a === null ? 'Montant non publié : à vérifier' : `${Math.round(a).toLocaleString('fr-FR')} € HT ${(ctx.maxAmount !== null && a > ctx.maxAmount) ? '(au-delà de la capacité visée)' : (ctx.minAmount !== null && a < ctx.minAmount) ? '(en dessous du seuil visé)' : '(dans la fourchette visée)'}` });
  const refs = ctx.references.filter((r) => r.trades.some((t) => core.includes(t))).length;
  d.push({ criterion: 'Références disponibles', max: 10, points: refs >= 2 ? 10 : refs === 1 ? 5 : 0, reason: `${refs} référence(s) validée(s) sur ces métiers` });
  const wantsQual = /(qualibat|qualifelec|rge|iso)/.test(text);
  const hasQual = ctx.qualifications.trim().length > 0;
  d.push({ criterion: 'Exigences administratives et techniques', max: 10, points: !wantsQual ? 7 : hasQual ? 8 : 2,
    reason: !wantsQual ? 'Pas d\'exigence particulière visible dans l\'annonce : lire le RC' : hasQual ? 'Qualification demandée : vérifier qu\'elle figure au profil' : 'Qualification demandée et aucune qualification renseignée au profil' });
  const days = n.deadline ? Math.floor((new Date(n.deadline).getTime() - now.getTime()) / 86400000) : null;
  d.push({ criterion: 'Délai de réponse', max: 10, points: days === null ? 5 : days >= 15 ? 10 : days >= 7 ? 5 : 0,
    reason: days === null ? 'Date limite non indiquée : à vérifier' : `${days} jour(s) avant la date limite` });
  const out = OUT_OF_SCOPE.filter((w) => text.includes(w));
  if (out.length) d.push({ criterion: 'Risque : prestations hors périmètre', max: 0, points: -15, reason: `Mentions : ${out.join(', ')} (sous-traitance ou groupement à prévoir)` });
  const score = Math.max(0, Math.min(100, d.reduce((s, x) => s + x.points, 0)));
  return { score, details: d };
}

// ---------------------------------------------------------------- Enregistrement : dédoublonnage + historique
export async function upsertNotices(db: Db, notices: Notice[], ctx: ScoreContext, watches: Watch[]) {
  let created = 0, updated = 0, grouped = 0, filtered = 0;
  for (const n of notices) {
    const matched = watches.map((w) => matchesWatch(n, w)).find((m) => m.ok);
    if (!matched) { filtered++; continue; }
    const { score, details } = scoreNotice(n, ctx);
    const reasons = [{ criterion: 'Profil de veille', max: 0, points: 0, reason: matched.reasons.join(' · ') }, ...details];
    const existing = (await db.query('SELECT * FROM tender_notice WHERE source=$1 AND source_id=$2', [n.source, n.source_id])).rows[0];
    if (existing) {
      const changed = existing.title !== n.title || String(existing.deadline ?? '') !== String(n.deadline ? new Date(n.deadline).toISOString() : '') && !!n.deadline;
      await db.query(`UPDATE tender_notice SET last_seen=now(), title=$2, deadline=$3, score=$4, score_details=$5, raw=$6,
          versions = CASE WHEN $7 THEN versions || jsonb_build_array(jsonb_build_object('at', now(), 'title', title, 'deadline', deadline)) ELSE versions END WHERE id=$1`,
        [existing.id, n.title, n.deadline, score, JSON.stringify(reasons), JSON.stringify(n.raw), changed]);
      updated++;
      continue;
    }
    // Republication / rectificatif : même acheteur et intitulé très proche → même groupe
    const candidates = (await db.query(`SELECT id, group_id, title, buyer FROM tender_notice WHERE publication_date >= ($1::date - 180) OR publication_date IS NULL ORDER BY first_seen`, [n.publication_date ?? new Date().toISOString().slice(0, 10)])).rows;
    const twin = candidates.find((c) => similarity(c.title, n.title) >= 0.85 && (similarity(c.buyer, n.buyer) >= 0.8 || norm(c.buyer) === norm(n.buyer)));
    const ins = (await db.query(`INSERT INTO tender_notice(source, source_id, group_id, title, buyer, buyer_type, publication_date, deadline, departments, cpv, descriptors, amount, procedure, notice_kind, url, raw, score, score_details)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
      [n.source, n.source_id, twin ? (twin.group_id ?? twin.id) : null, n.title, n.buyer, n.buyer_type, n.publication_date, n.deadline, n.departments, n.cpv, n.descriptors, n.amount,
        n.procedure, n.notice_kind, n.url, JSON.stringify(n.raw), score, JSON.stringify(reasons)])).rows[0];
    if (twin) { grouped++; await db.query('UPDATE tender_notice SET group_id=COALESCE(group_id, id) WHERE id=$1', [twin.id]); }
    else await db.query('UPDATE tender_notice SET group_id=id WHERE id=$1', [ins.id]);
    created++;
  }
  return { created, updated, grouped, filtered };
}

export async function scoreContext(db: Db): Promise<ScoreContext> {
  const refs = (await db.query('SELECT trades FROM company_reference WHERE validated')).rows;
  const prof = (await db.query('SELECT qualifications FROM company_profile WHERE id=1')).rows[0];
  const w = (await db.query('SELECT min(min_amount) mn, max(max_amount) mx FROM tender_watch WHERE active')).rows[0];
  return { references: refs, qualifications: prof?.qualifications ?? '', minAmount: w.mn === null ? null : Number(w.mn), maxAmount: w.mx === null ? null : Number(w.mx) };
}

/** Lance un connecteur et enregistre son état (statut explicite, erreur lisible). */
export async function runConnector(db: Db, code: string, fetcher: Fetcher) {
  const c = (await db.query('SELECT * FROM connector WHERE code=$1', [code])).rows[0];
  if (!c) throw new Error('Connecteur inconnu');
  if (code !== 'boamp') return { status: c.status, message: c.notes };
  const res = await fetchBoamp(c.config, fetcher);
  const watches = (await db.query('SELECT * FROM tender_watch WHERE active')).rows as Watch[];
  const stats = res.notices.length ? await upsertNotices(db, res.notices, await scoreContext(db), watches) : { created: 0, updated: 0, grouped: 0, filtered: 0 };
  await db.query(`UPDATE connector SET status=$2, last_run_at=now(), last_error=$3, last_result=$4 WHERE code=$1`,
    [code, res.status, res.error ?? null, JSON.stringify({ fetched: res.fetched, ...stats })]);
  return { status: res.status, error: res.error, fetched: res.fetched, ...stats };
}
