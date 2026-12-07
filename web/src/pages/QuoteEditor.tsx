import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, fmtEur, fmtPct } from '../api';
import { useSession } from '../session';
import { ActionButton, Badge, Field, Modal, PageHeader, errorText, fieldErrors, toast } from '../ui';
import { QUOTE_STATUS, TEMPLATES } from '../labels';
import { computeTotals, lineNumbers, type DocLine } from '../../../shared/quote';

interface Line { line_type: 'section' | 'item' | 'text'; level: number; code: string; designation: string; description: string; unit_code: string | null; quantity: string | null; unit_price: string | null;
  discount_pct: string; vat_rate: string | null; is_option: boolean; price_item_id: string | null; unit_cost?: string | null; cost_by_kind?: Record<string, string> | null; hours_per_unit?: string | null; _k: number }
interface Version { id: string; version: number; kind: string; amendment_number: string | null; status: string; doc_date: string; validity_days: number; intro_text: string; payment_terms: string; conditions: string;
  exclusions: string; observations: string; delay_text: string; discount_pct: string; deposit_pct: string; frozen_at: string | null; pdf_file_id: string | null; accepted_by_name: string | null; accepted_at: string | null; lines: Line[] }
interface Quote { id: string; number: string; title: string; template: string; client_id: string; client_name: string; site_line1: string; site_postal: string; site_city: string; contact_name: string; trade_code: string | null;
  site_label: string; site_line2: string; versions: { id: string; version: number; kind: string; amendment_number: string | null; status: string; total_ht: string; total_ttc: string; doc_date: string }[];
  events: { at: string; event: string; user_name: string | null; version: number | null; details: Record<string, unknown> }[]; site: { id: string; code: string } | null }
interface Refs { units: { code: string; label: string }[]; vatRates: { rate: string; label: string; is_active: boolean }[] }

let K = 0;
const withKeys = (ls: Omit<Line, '_k'>[]) => ls.map((l) => ({ ...l, _k: ++K, quantity: l.quantity ?? null, unit_price: l.unit_price ?? null, vat_rate: l.vat_rate ?? null, discount_pct: l.discount_pct ?? '0' })) as Line[];
const clean = (v: string | null | undefined) => (v === null || v === undefined ? null : String(Number(v)) === 'NaN' ? v : String(Number(v)));
const EVENTS: Record<string, string> = { creation: 'Création', brouillon_enregistre: 'Brouillon enregistré', envoye: 'Envoyé (version figée)', nouvelle_version: 'Nouvelle version', accepte: 'Accepté', refuse: 'Refusé', annule: 'Annulé', avenant_cree: 'Avenant créé', entete_modifie: 'En-tête modifié', archive: 'Archivé', desarchive: 'Désarchivé' };

export default function QuoteEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useSession();
  const cost = can('prices.cost.read');
  const [q, setQ] = useState<Quote | null>(null);
  const [vid, setVid] = useState<string | null>(null);
  const [v, setV] = useState<Version | null>(null);
  const [refs, setRefs] = useState<Refs | null>(null);
  const [dirty, setDirty] = useState(false);
  const [modal, setModal] = useState<null | 'library' | 'accept' | 'refuse' | 'header'>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const insertAt = useRef<number | null>(null);

  const loadQuote = async (pick?: string) => {
    const d = await api.get<Quote>(`/api/quotes/${id}`);
    setQ(d);
    const target = pick ?? vid ?? [...d.versions].reverse().find((x) => x.kind === 'devis')?.id ?? d.versions[d.versions.length - 1].id;
    setVid(target);
  };
  useEffect(() => { api.get<Refs>('/api/refs').then(setRefs); loadQuote(); }, [id]);
  useEffect(() => { if (vid) api.get<Version>(`/api/quotes/${id}/versions/${vid}`).then((x) => { setV({ ...x, lines: withKeys(x.lines) }); setDirty(false); }); }, [vid]);
  useEffect(() => { const w = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); }; window.addEventListener('beforeunload', w); return () => window.removeEventListener('beforeunload', w); }, [dirty]);

  const editable = !!v && v.status === 'brouillon' && !v.frozen_at && can('quotes.write');
  const totals = useMemo(() => { try { return v ? computeTotals(v.lines as DocLine[], { discount_pct: v.discount_pct, deposit_pct: v.deposit_pct }) : null; } catch { return null; } }, [v]);
  const numbers = useMemo(() => (v ? lineNumbers(v.lines as DocLine[]) : []), [v]);
  if (!q || !v || !refs) return <p className="muted">Chargement…</p>;
  const defaultVat = refs.vatRates.find((x) => x.is_active)?.rate ?? '20';

  const set = (patch: Partial<Version>) => { setV({ ...v, ...patch }); setDirty(true); };
  const setLine = (i: number, patch: Partial<Line>) => set({ lines: v.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const insert = (ls: Line[], at = insertAt.current) => { const a = [...v.lines]; a.splice(at ?? a.length, 0, ...ls); set({ lines: a }); insertAt.current = null; };
  const add = (t: Line['line_type'], level = 1) => insert(withKeys([{ line_type: t, level, code: '', designation: '', description: '', unit_code: t === 'item' ? 'u' : null, quantity: t === 'item' ? '1' : null,
    unit_price: null, discount_pct: '0', vat_rate: t === 'item' ? defaultVat : null, is_option: false, price_item_id: null }]));
  const move = (i: number, d: number) => { const a = [...v.lines]; const [x] = a.splice(i, 1); a.splice(Math.max(0, Math.min(a.length, i + d)), 0, x); set({ lines: a }); };

  const save = async () => {
    setErrs({});
    try {
      const body = { ...v, lines: v.lines.map(({ _k, ...l }) => ({ ...l, quantity: l.line_type === 'item' ? (l.quantity ?? '0') : null })) };
      await api.put(`/api/quotes/${id}/versions/${v.id}`, body);
      setDirty(false); toast.ok('Devis enregistré.'); loadQuote(v.id);
      return true;
    } catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); return false; }
  };
  const act = async (url: string, body: unknown = {}, msg?: string) => { await api.post(url, body); if (msg) toast.ok(msg); await loadQuote(); api.get<Version>(`/api/quotes/${id}/versions/${vid}`).then((x) => setV({ ...x, lines: withKeys(x.lines) })); };
  const openPdf = async (archive = false) => { if (dirty && !(await save())) return; window.open(`/api/quotes/${id}/versions/${v.id}/pdf${archive ? '?archive=1' : ''}`, '_blank'); };
  const isAvenant = v.kind === 'avenant';
  const accepted = q.versions.find((x) => x.kind === 'devis' && x.status === 'accepte');

  return (
    <>
      <PageHeader title={`${isAvenant ? `Avenant ${v.amendment_number ?? '(brouillon)'}` : `Devis ${q.number}`} – ${q.title}`}
        sub={<>{q.client_name} · {TEMPLATES[q.template]}{q.site_city ? ` · ${q.site_line1} ${q.site_postal} ${q.site_city}` : ''}{q.site && <> · <Link to={`/chantiers/${q.site.id}`}>Chantier {q.site.code}</Link></>}</>}
        actions={<><Link className="btn ghost" to="/devis">‹ Devis</Link>{can('quotes.write') && <button className="btn ghost" onClick={() => setModal('header')}>En-tête</button>}</>} />

      <div className="stick-actions">
        <div className="versions">{q.versions.map((x) => <button key={x.id} className={'btn small ' + (x.id === v.id ? 'primary' : 'ghost')} onClick={() => { if (dirty && !confirm('Modifications non enregistrées : changer de version quand même ?')) return; setVid(x.id); }}>
          {x.kind === 'avenant' ? (x.amendment_number ?? 'Avenant') : `V${x.version}`} <Badge map={QUOTE_STATUS} value={x.status} /></button>)}</div>
        <span style={{ flex: 1 }} />
        {editable && <button className="btn primary" onClick={save} disabled={!dirty}>{dirty ? 'Enregistrer' : 'Enregistré ✓'}</button>}
        <button className="btn" onClick={() => openPdf(false)}>{v.frozen_at ? 'PDF' : 'Aperçu PDF'}</button>
        {v.pdf_file_id && <button className="btn ghost" onClick={() => openPdf(true)} title="Document exact transmis au client">PDF archivé</button>}
        {cost && <a className="btn ghost" href={`/api/docs/quotes/${id}/versions/${v.id}/costing.pdf`} target="_blank">Feuille de chiffrage</a>}
        {v.status === 'brouillon' && can('quotes.validate') && <ActionButton className="btn" confirmText="Envoyer fige cette version (elle ne pourra plus être modifiée). Continuer ?"
          action={async () => { if (dirty && !(await save())) throw new Error('Enregistrement impossible'); await act(`/api/quotes/${id}/versions/${v.id}/send`, {}, 'Devis marqué comme envoyé.'); }}>Marquer envoyé</ActionButton>}
        {['brouillon', 'envoye'].includes(v.status) && can('quotes.validate') && <button className="btn" onClick={async () => { if (dirty && !(await save())) return; setModal('accept'); }}>Accepté par le client…</button>}
        {v.status === 'envoye' && can('quotes.validate') && <button className="btn ghost" onClick={() => setModal('refuse')}>Refusé…</button>}
        {!isAvenant && ['envoye', 'refuse', 'expire'].includes(v.status) && can('quotes.write') && <ActionButton className="btn" action={async () => { const r = await api.post<{ version_id: string }>(`/api/quotes/${id}/revise`); await loadQuote(r.version_id); }} ok="Nouvelle version créée.">Nouvelle version</ActionButton>}
        {accepted && can('quotes.write') && <ActionButton className="btn" action={async () => { const r = await api.post<{ version_id: string }>(`/api/quotes/${id}/amendments`); await loadQuote(r.version_id); }} ok="Avenant créé.">+ Avenant</ActionButton>}
        {accepted && can('invoices.write') && <ActionButton className="btn ghost" action={async () => { const r = await api.post<{ id: string }>('/api/invoices/deposit', { quote_id: id }); nav(`/factures/${r.id}`); }}>Facture d'acompte</ActionButton>}
        {accepted && can('invoices.write') && <ActionButton className="btn ghost" action={async () => { const r = await api.post<{ id: string }>('/api/invoices/final', { quote_id: id }); nav(`/factures/${r.id}`); }}>Facture finale</ActionButton>}
        {can('quotes.write') && <ActionButton className="btn ghost" action={async () => { const r = await api.post<{ id: string }>(`/api/quotes/${id}/duplicate`, {}); nav(`/devis/${r.id}`); }} ok="Devis dupliqué.">Dupliquer</ActionButton>}
      </div>

      {v.status === 'accepte' && <p className="alert ok">Accepté le {fmtDate(v.accepted_at)} par {v.accepted_by_name}. Toute modification passe par un avenant.</p>}
      {v.frozen_at && v.status !== 'accepte' && <p className="alert warn">Version figée (envoyée le {fmtDate(v.frozen_at)}) : créez une nouvelle version pour la modifier.</p>}

      <div className="editor-grid">
        <div>
          <section className="card">
            <h2>{isAvenant ? 'Travaux de l\'avenant' : 'Lignes du devis'}</h2>
            <div className="table-wrap"><table className="table lines-table"><thead><tr><th>N°</th><th>Désignation</th><th>U</th><th className="num">Qté</th><th className="num">PU HT</th><th className="num">Rem. %</th><th className="num">TVA</th><th className="num">Montant HT</th><th></th></tr></thead>
              <tbody>
                {v.lines.map((l, i) => <tr key={l._k} className={l.line_type + (l.is_option ? ' option' : '')}>
                  <td className="mini">{l.line_type === 'item' && editable ? <input value={l.code} placeholder={numbers[i]} onChange={(e) => setLine(i, { code: e.target.value })} style={{ width: 52 }} /> : (l.code || numbers[i])}</td>
                  <td colSpan={l.line_type === 'item' ? 1 : 7}>
                    <input value={l.designation} disabled={!editable} placeholder={l.line_type === 'section' ? (l.level === 1 ? 'Titre du lot' : 'Sous-lot') : l.line_type === 'text' ? 'Texte libre' : 'Désignation'} onChange={(e) => setLine(i, { designation: e.target.value })} />
                    {l.line_type === 'item' && (editable || l.description) && <textarea className="desc" rows={l.description ? 2 : 1} value={l.description} disabled={!editable} placeholder="Description (facultatif)" onChange={(e) => setLine(i, { description: e.target.value })} />}
                    {l.line_type === 'item' && <div className="mini">{l.is_option && <span className="badge orange">option</span>}{cost && l.unit_cost && <> déboursé {fmtEur(l.unit_cost)}/u{l.unit_price && Number(l.unit_price) * (1 - Number(l.discount_pct) / 100) < Number(l.unit_cost) && <span className="badge red">sous le coût</span>}</>}</div>}
                    {errs[`lines.${i}.designation`] && <span className="field-error">{errs[`lines.${i}.designation`]}</span>}
                  </td>
                  {l.line_type === 'item' && <>
                    <td><select value={l.unit_code ?? ''} disabled={!editable} onChange={(e) => setLine(i, { unit_code: e.target.value })}>{refs.units.map((u) => <option key={u.code} value={u.code}>{u.code}</option>)}</select></td>
                    <td><input className="num-in" inputMode="decimal" value={l.quantity ?? ''} disabled={!editable} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
                    <td><input className="num-in" inputMode="decimal" value={l.unit_price ?? ''} placeholder="à chiffrer" disabled={!editable} onChange={(e) => setLine(i, { unit_price: e.target.value === '' ? null : e.target.value })} /></td>
                    <td><input className="num-in" style={{ width: 54 }} inputMode="decimal" value={l.discount_pct} disabled={!editable} onChange={(e) => setLine(i, { discount_pct: e.target.value })} /></td>
                    <td><select value={clean(l.vat_rate) ?? ''} disabled={!editable} onChange={(e) => setLine(i, { vat_rate: e.target.value })}>{refs.vatRates.filter((r) => r.is_active || Number(r.rate) === Number(l.vat_rate)).map((r) => <option key={r.rate} value={clean(r.rate)!}>{Number(r.rate)} %</option>)}</select></td>
                    <td className="amount">{totals ? fmtEur(totals.line_amounts[i]) : ''}</td>
                  </>}
                  {l.line_type === 'section' && null}
                  <td className="row-actions">{editable && <>
                    <button className="btn ghost small" title="Monter" onClick={() => move(i, -1)}>↑</button><button className="btn ghost small" title="Descendre" onClick={() => move(i, 1)}>↓</button>
                    {l.line_type === 'item' && <button className={'btn ghost small' + (l.is_option ? ' primary' : '')} title="Option (non comprise dans le total)" onClick={() => setLine(i, { is_option: !l.is_option })}>Opt</button>}
                    <button className="btn ghost small" title="Insérer un ouvrage ici" onClick={() => { insertAt.current = i + 1; setModal('library'); }}>+</button>
                    <button className="btn ghost small" title="Supprimer" onClick={() => set({ lines: v.lines.filter((_, j) => j !== i) })}>✕</button></>}</td>
                </tr>)}
                {!v.lines.length && <tr><td colSpan={9} className="empty">Aucune ligne. Ajoutez un lot, puis des ouvrages depuis la bibliothèque ou en saisie libre.</td></tr>}
              </tbody></table></div>
            {editable && <div className="actions" style={{ marginTop: 10 }}>
              <button className="btn small" onClick={() => add('section', 1)}>+ Lot</button><button className="btn small" onClick={() => add('section', 2)}>+ Sous-lot</button>
              <button className="btn small primary" onClick={() => { insertAt.current = null; setModal('library'); }}>+ Ouvrage de la bibliothèque</button>
              <button className="btn small" onClick={() => add('item')}>+ Ligne libre</button><button className="btn small" onClick={() => add('text')}>+ Texte</button></div>}
          </section>

          <section className="card">
            <h2>Conditions</h2>
            <div className="form-grid">
              <Field label="Date" error={errs.doc_date}><input type="date" value={v.doc_date} disabled={!editable} onChange={(e) => set({ doc_date: e.target.value })} /></Field>
              <Field label="Validité (jours)"><input type="number" min={1} value={v.validity_days} disabled={!editable} onChange={(e) => set({ validity_days: Number(e.target.value) })} /></Field>
              <Field label="Remise globale %"><input inputMode="decimal" value={clean(v.discount_pct) ?? ''} disabled={!editable} onChange={(e) => set({ discount_pct: e.target.value })} /></Field>
              <Field label="Acompte à la commande %"><input inputMode="decimal" value={clean(v.deposit_pct) ?? ''} disabled={!editable} onChange={(e) => set({ deposit_pct: e.target.value })} /></Field>
              <Field label="Délai d'exécution"><input value={v.delay_text} disabled={!editable} onChange={(e) => set({ delay_text: e.target.value })} placeholder="ex. 3 semaines" /></Field>
              {(['intro_text', 'payment_terms', 'conditions', 'exclusions', 'observations'] as const).map((k) => <Field key={k} wide label={{ intro_text: 'Introduction', payment_terms: 'Conditions de règlement', conditions: 'Conditions particulières', exclusions: 'Exclusions', observations: 'Observations' }[k]}>
                <textarea rows={2} value={v[k]} disabled={!editable} onChange={(e) => set({ [k]: e.target.value })} /></Field>)}
            </div>
          </section>

          <section className="card">
            <h2>Historique</h2>
            <table className="table compact"><tbody>{q.events.map((e, i) => <tr key={i}><td>{fmtDateTime(e.at)}</td><td>{EVENTS[e.event] ?? e.event}{e.version ? ` (V${e.version})` : ''}</td><td className="muted">{e.user_name}</td></tr>)}</tbody></table>
          </section>
        </div>

        <aside className="calc-panel"><section className="card sticky">
          <h2>Totaux</h2>
          {totals && <table className="calc-table"><tbody>
            {Number(totals.discount_amount) !== 0 && <><tr><td>Total HT brut</td><td>{fmtEur(totals.total_ht_brut)}</td></tr><tr><td>Remise</td><td>−{fmtEur(totals.discount_amount)}</td></tr></>}
            <tr className="sub"><td>Total HT</td><td>{fmtEur(totals.total_ht)}</td></tr>
            {totals.vat.map((x) => <tr key={x.rate}><td>TVA {Number(x.rate)} % sur {fmtEur(x.base_ht)}</td><td>{fmtEur(x.vat)}</td></tr>)}
            <tr className="total"><td>Total TTC</td><td>{fmtEur(totals.total_ttc)}</td></tr>
            {Number(v.deposit_pct) > 0 && <tr><td>Acompte {Number(v.deposit_pct)} %</td><td>{fmtEur(totals.deposit_amount)}</td></tr>}
            {Number(totals.options_ht) > 0 && <tr><td>Options (non incluses)</td><td>{fmtEur(totals.options_ht)} HT</td></tr>}
            {cost && <><tr className="sub"><td>Prix de revient</td><td>{totals.total_cost ? fmtEur(totals.total_cost) : '—'}</td></tr>
              <tr><td>Marge brute</td><td className={Number(totals.margin) < 0 ? 'text-err' : ''}>{totals.margin ? `${fmtEur(totals.margin)} (${fmtPct(totals.margin_pct)})` : 'coûts incomplets'}</td></tr></>}
          </tbody></table>}
          {totals?.warnings.slice(0, 6).map((w, i) => <p key={i} className={'alert ' + (w.code === 'sous_cout' || w.code === 'sans_prix' ? 'err' : 'warn')}>{w.message}</p>)}
          {totals && totals.warnings.length > 6 && <p className="muted small">… et {totals.warnings.length - 6} autre(s) alerte(s).</p>}
          {editable && <button className="btn primary block" onClick={save} disabled={!dirty}>{dirty ? 'Enregistrer' : 'Enregistré ✓'}</button>}
        </section></aside>
      </div>

      {modal === 'library' && <LibraryPicker template={q.template} onClose={() => setModal(null)} onPick={(l) => { insert(withKeys([l as Omit<Line, '_k'>])); toast.ok('Ouvrage ajouté.'); }} />}
      {modal === 'accept' && <AcceptModal isAvenant={isAvenant} onClose={() => setModal(null)} onDone={async (b) => {
        const r = await api.post<{ site_id: string | null }>(`/api/quotes/${id}/versions/${v.id}/accept`, b);
        setModal(null); toast.ok(r.site_id && !isAvenant ? 'Devis accepté : chantier créé.' : 'Acceptation enregistrée.'); await loadQuote(); setVid(v.id); api.get<Version>(`/api/quotes/${id}/versions/${v.id}`).then((x) => setV({ ...x, lines: withKeys(x.lines) }));
      }} uploadSignature={async (f) => { const fd = new FormData(); fd.append('file', f); await api.post(`/api/quotes/${id}/versions/${v.id}/signature`, fd); toast.ok('Signature jointe.'); }} />}
      {modal === 'refuse' && <Modal title="Devis refusé" onClose={() => setModal(null)}><RefuseForm onSubmit={async (reason) => { await act(`/api/quotes/${id}/versions/${v.id}/refuse`, { reason }, 'Refus enregistré.'); setModal(null); }} /></Modal>}
      {modal === 'header' && <HeaderModal q={q} onClose={() => setModal(null)} onSaved={() => { setModal(null); loadQuote(); }} />}
    </>
  );
}

function LibraryPicker({ template, onClose, onPick }: { template: string; onClose: () => void; onPick: (l: Record<string, unknown>) => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<{ id: string; code: string; designation: string; unit_code: string; calc_prix_vente: string; trade_label: string; reliability: string }[]>([]);
  useEffect(() => { const t = setTimeout(() => api.get<{ rows: typeof rows }>(`/api/prices?q=${encodeURIComponent(q)}&pageSize=40`).then((r) => setRows(r.rows)), 200); return () => clearTimeout(t); }, [q]);
  const pick = async (itemId: string) => { try { onPick(await api.get(`/api/quotes/library-line/${itemId}?template=${template}`)); } catch (e) { toast.err(errorText(e)); } };
  return (
    <Modal title="Ajouter un ouvrage de la bibliothèque" onClose={onClose} wide>
      <input className="search" style={{ width: '100%' }} autoFocus placeholder="Rechercher : code, désignation…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="table-wrap report-list" style={{ maxHeight: 420 }}><table className="table clickable"><tbody>
        {rows.map((r) => <tr key={r.id} onClick={() => pick(r.id)}><td><code>{r.code}</code></td><td>{r.designation}<div className="mini">{r.trade_label}{r.reliability !== 'verifie' && <span className="badge orange">{r.reliability === 'a_valider' ? 'prix à valider' : 'estimation'}</span>}</div></td><td>{r.unit_code}</td><td className="num">{fmtEur(r.calc_prix_vente)}</td></tr>)}
        {!rows.length && <tr><td className="empty">Aucun ouvrage. Créez-les dans la bibliothèque de prix.</td></tr>}
      </tbody></table></div>
      <p className="muted small">Le prix et le déboursé sont copiés dans le devis : une modification ultérieure de la bibliothèque ne changera pas ce devis. Cliquez plusieurs ouvrages à la suite si besoin.</p>
    </Modal>
  );
}

function AcceptModal({ isAvenant, onClose, onDone, uploadSignature }: { isAvenant: boolean; onClose: () => void; onDone: (b: Record<string, unknown>) => Promise<void>; uploadSignature: (f: File) => Promise<void> }) {
  const [b, setB] = useState({ accepted_by_name: '', accepted_at: new Date().toISOString().slice(0, 10), note: '', create_site: true });
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={isAvenant ? 'Acceptation de l\'avenant' : 'Acceptation du devis'} onClose={onClose}>
      <div className="form-grid">
        <Field label="Signataire (nom et qualité) *" wide><input autoFocus value={b.accepted_by_name} onChange={(e) => setB({ ...b, accepted_by_name: e.target.value })} /></Field>
        <Field label="Date d'acceptation"><input type="date" value={b.accepted_at} onChange={(e) => setB({ ...b, accepted_at: e.target.value })} /></Field>
        <Field label="Signature scannée (facultatif)"><input type="file" accept="image/png,image/jpeg" onChange={(e) => e.target.files?.[0] && uploadSignature(e.target.files[0]).catch((x) => toast.err(errorText(x)))} /></Field>
        <Field label="Note" wide><input value={b.note} onChange={(e) => setB({ ...b, note: e.target.value })} placeholder="ex. bon pour accord reçu par e-mail le…" /></Field>
        {!isAvenant && <label className="check" style={{ gridColumn: '1/-1' }}><input type="checkbox" checked={b.create_site} onChange={(e) => setB({ ...b, create_site: e.target.checked })} /> Créer le chantier (budget repris du devis)</label>}
      </div>
      <p className="muted small">La version est figée. Les modifications ultérieures passeront par un avenant.</p>
      <div className="actions end"><button className="btn ghost" onClick={onClose}>Annuler</button>
        <button className="btn primary" disabled={busy || b.accepted_by_name.trim().length < 2} onClick={async () => { setBusy(true); try { await onDone(b); } catch (e) { toast.err(errorText(e)); } finally { setBusy(false); } }}>Enregistrer l'acceptation</button></div>
    </Modal>
  );
}

function RefuseForm({ onSubmit }: { onSubmit: (reason: string) => Promise<void> }) {
  const [r, setR] = useState('');
  return <><Field label="Motif (facultatif)"><textarea rows={3} value={r} onChange={(e) => setR(e.target.value)} placeholder="ex. prix trop élevé, délai…" /></Field>
    <div className="actions end"><ActionButton className="btn primary" action={() => onSubmit(r)}>Enregistrer le refus</ActionButton></div></>;
}

function HeaderModal({ q, onClose, onSaved }: { q: Quote; onClose: () => void; onSaved: () => void }) {
  const [h, setH] = useState({ client_id: q.client_id, title: q.title, template: q.template, trade_code: q.trade_code ?? '', site_label: q.site_label, site_line1: q.site_line1, site_line2: q.site_line2, site_postal: q.site_postal, site_city: q.site_city, contact_name: q.contact_name });
  return (
    <Modal title="En-tête du devis" onClose={onClose}>
      <div className="form-grid">
        <Field label="Objet" wide><input value={h.title} onChange={(e) => setH({ ...h, title: e.target.value })} /></Field>
        <Field label="Modèle"><select value={h.template} onChange={(e) => setH({ ...h, template: e.target.value })}>{Object.entries(TEMPLATES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Interlocuteur"><input value={h.contact_name} onChange={(e) => setH({ ...h, contact_name: e.target.value })} /></Field>
        <Field label="Adresse des travaux" wide><input value={h.site_line1} onChange={(e) => setH({ ...h, site_line1: e.target.value })} /></Field>
        <Field label="Code postal"><input value={h.site_postal} onChange={(e) => setH({ ...h, site_postal: e.target.value })} /></Field>
        <Field label="Ville"><input value={h.site_city} onChange={(e) => setH({ ...h, site_city: e.target.value })} /></Field>
      </div>
      <div className="actions end"><ActionButton className="btn primary" action={async () => { await api.put(`/api/quotes/${q.id}`, h); onSaved(); }} ok="En-tête enregistré.">Enregistrer</ActionButton></div>
    </Modal>
  );
}
