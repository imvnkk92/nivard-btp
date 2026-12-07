import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDate, fmtEur, fmtNum, fmtPct } from '../api';
import { useSession } from '../session';
import ClientSelect from '../ClientSelect';
import { ActionButton, Field, Modal, PageHeader, errorText, toast, useLoad } from '../ui';
import { DPGF_ALERT_TONE } from '../labels';

interface Sug { id: string; code: string; designation: string; unit_code: string; score: number; same_unit: boolean }
interface Line { id: string; sheet_name: string; row_number: number; kind: string; level: number; code: string; designation: string; unit_raw: string; unit_code: string | null; quantity_source: string | null; quantity: string | null;
  source_unit_price: string | null; unit_price: string | null; price_source: string; price_item_id: string | null; item_code: string | null; item_designation: string | null; item_reliability: string | null; match_score: string | null;
  suggestions: Sug[]; unit_cost?: string | null; validated: boolean; alerts: string[]; note: string; cctp_number: string | null; cctp_title: string | null; cctp_page: number | null }
interface Imp { id: string; original_name: string; tender_id: string | null; tender_title: string | null; quote_id: string | null; quote_number: string | null; template: string; created_at: string;
  exports: { id: string; version: number; total_ht: string; created_at: string }[]; alert_labels: Record<string, string>; alert_counts: Record<string, number>;
  summary: { total_ht: string; cost: string | null; margin_pct: string | null; cost_coverage_pct: string | null }; lines: Line[] }

export default function DpgfDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useSession();
  const cost = can('prices.cost.read');
  const w = can('tenders.write') && cost;
  const [d, reload] = useLoad(() => api.get<Imp>(`/api/dpgf/${id}`), [id]);
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState<Record<string, { quantity?: string; unit_price?: string }>>({});
  const [modal, setModal] = useState<null | 'quote' | 'cctp'>(null);
  if (!d) return <p className="muted">Chargement…</p>;
  const items = d.lines.filter((l) => l.kind === 'item');
  const validated = items.filter((l) => l.validated).length;
  const shown = d.lines.filter((l) => !filter || (filter === 'non_valide' ? l.kind === 'item' && !l.validated : l.alerts.includes(filter)));
  const patch = async (l: Line, body: Record<string, unknown>) => { try { await api.patch(`/api/dpgf/${d.id}/lines/${l.id}`, body); setDraft((x) => { const n = { ...x }; delete n[l.id]; return n; }); reload(); } catch (e) { toast.err(errorText(e)); } };
  const commit = (l: Line) => { const x = draft[l.id]; if (!x) return; const b: Record<string, unknown> = {}; if (x.quantity !== undefined) b.quantity = x.quantity === '' ? null : x.quantity; if (x.unit_price !== undefined) b.unit_price = x.unit_price === '' ? null : x.unit_price; patch(l, b); };
  return <>
    <PageHeader title={`DPGF – ${d.original_name}`} sub={<>{d.tender_id ? <Link to={`/appels-offres/${d.tender_id}`}>{d.tender_title}</Link> : 'Sans dossier'} · importé le {fmtDate(d.created_at)}{d.quote_id && <> · devis <Link to={`/devis/${d.quote_id}`}>{d.quote_number}</Link></>}</>}
      actions={<Link className="btn ghost" to="/appels-offres?tab=dpgf">‹ DPGF</Link>} />
    <div className="kpis">
      <div className="kpi"><span className="kpi-label">Lignes validées</span><strong className="kpi-value">{validated} / {items.length}</strong></div>
      <div className="kpi"><span className="kpi-label">Total HT</span><strong className="kpi-value">{fmtEur(d.summary.total_ht)}</strong></div>
      {cost && <div className={'kpi' + (Number(d.summary.margin_pct) < 15 ? ' warn' : '')}><span className="kpi-label">Marge (lignes dont le coût est connu)</span><strong className="kpi-value">{fmtPct(d.summary.margin_pct)}</strong><span className="kpi-sub">couverture coûts {fmtPct(d.summary.cost_coverage_pct)}</span></div>}
    </div>
    <div className="stick-actions">
      <select value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">Toutes les lignes</option><option value="non_valide">Non validées</option>{Object.entries(d.alert_counts).map(([k, n]) => <option key={k} value={k}>{d.alert_labels[k] ?? k} ({n})</option>)}</select>
      <span style={{ flex: 1 }} />
      {w && <ActionButton className="btn" action={async () => { const r = await api.post<{ validated: number }>(`/api/dpgf/${d.id}/validate-lines`); toast.ok(`${r.validated} ligne(s) validée(s) (lignes chiffrées sans alerte bloquante).`); reload(); }}>Valider les lignes sans alerte</ActionButton>}
      {w && d.tender_id && <button className="btn" onClick={() => setModal('cctp')}>Rapprocher du CCTP</button>}
      {cost && <a className="btn ghost" href={`/api/dpgf/${d.id}/control.xlsx`}>Tableau de contrôle</a>}
      <a className="btn ghost" href={`/api/dpgf/${d.id}/original`}>Fichier d'origine</a>
      {w && <ActionButton className="btn primary" confirmText={validated < items.length ? `${items.length - validated} ligne(s) ne sont pas validées : elles resteront sans prix dans la copie. Générer quand même ?` : undefined}
        action={async () => { const r = await api.post<{ id: string; version: number }>(`/api/dpgf/${d.id}/export`); toast.ok(`Copie complétée v${r.version} générée.`); window.location.href = `/api/dpgf/${d.id}/exports/${r.id}`; reload(); }}>Générer la copie complétée</ActionButton>}
      {w && can('quotes.write') && !d.quote_id && <button className="btn" onClick={() => setModal('quote')}>Créer le devis</button>}
    </div>
    {d.exports.length > 0 && <p className="muted small">Copies générées : {d.exports.map((e) => <a key={e.id} href={`/api/dpgf/${d.id}/exports/${e.id}`} style={{ marginRight: 10 }}>v{e.version} ({fmtEur(e.total_ht)}, {fmtDate(e.created_at)})</a>)}. Contrôlez les totaux à l'ouverture dans Excel avant dépôt.</p>}
    <section className="card"><div className="table-wrap"><table className="table lines-table"><thead><tr><th>Réf.</th><th>Désignation</th><th>U</th><th className="num">Qté</th><th>Ouvrage retenu</th>{cost && <th className="num">Coût</th>}<th className="num">PU HT</th><th className="num">Total</th><th>Contrôles</th><th>OK</th></tr></thead><tbody>
      {shown.map((l) => {
        if (l.kind !== 'item') return <tr key={l.id} className={l.kind === 'section' ? 'section' : 'text'}><td className="mini">{l.code}</td><td colSpan={cost ? 9 : 8}><strong>{l.designation}</strong>{l.kind === 'total' && l.source_unit_price && ` ${fmtEur(l.source_unit_price)}`}</td></tr>;
        const q = draft[l.id]?.quantity ?? (l.quantity !== null ? String(Number(l.quantity)) : '');
        const p = draft[l.id]?.unit_price ?? (l.unit_price !== null ? String(Number(l.unit_price)) : '');
        const total = q && p ? Number(q) * Number(p) : null;
        return <tr key={l.id} className={l.validated ? '' : 'pending'}>
          <td className="mini">{l.code}<div className="muted">{l.sheet_name} L{l.row_number}</div></td>
          <td>{l.designation}{l.cctp_number && <div className="mini">CCTP art. {l.cctp_number} {l.cctp_title} (p. {l.cctp_page})</div>}</td>
          <td>{l.unit_code ?? <span className="text-err">{l.unit_raw || '?'}</span>}{l.alerts.includes('unite_a_verifier') && w && <select className="mini" value="" onChange={(e) => e.target.value && patch(l, { unit_code: e.target.value })}><option value="">confirmer…</option><option value="ml">ml</option><option value="m2">m²</option><option value="m3">m³</option><option value="u">u</option></select>}</td>
          <td className="num"><input className="num-in" disabled={!w || l.validated} value={q} onChange={(e) => setDraft({ ...draft, [l.id]: { ...draft[l.id], quantity: e.target.value } })} onBlur={() => commit(l)} />
            {l.quantity_source !== null && l.quantity !== null && Number(l.quantity_source) !== Number(l.quantity) && <div className="mini">fichier : {fmtNum(l.quantity_source)}</div>}</td>
          <td>{w && !l.validated ? <select value={l.price_item_id ?? ''} onChange={(e) => patch(l, { price_item_id: e.target.value || null })}>
            <option value="">{l.price_item_id ? '— retirer —' : '— aucun (prix manuel) —'}</option>
            {l.price_item_id && !l.suggestions.some((s) => s.id === l.price_item_id) && <option value={l.price_item_id}>{l.item_code} {l.item_designation}</option>}
            {l.suggestions.map((s) => <option key={s.id} value={s.id}>{Math.round(s.score * 100)} % · {s.code} {s.designation} ({s.unit_code}){s.same_unit ? '' : ' ⚠ unité'}</option>)}</select>
            : l.item_code ? <span className="mini">{l.item_code} {l.item_designation}</span> : <span className="mini muted">prix manuel</span>}
            {l.item_reliability && l.item_reliability !== 'verifie' && <span className="badge orange">{l.item_reliability === 'a_valider' ? 'prix à valider' : 'estimation'}</span>}</td>
          {cost && <td className="num">{fmtEur(l.unit_cost)}</td>}
          <td className="num"><input className="num-in" disabled={!w || l.validated} value={p} placeholder="à chiffrer" onChange={(e) => setDraft({ ...draft, [l.id]: { ...draft[l.id], unit_price: e.target.value } })} onBlur={() => commit(l)} /></td>
          <td className="amount">{total !== null ? fmtEur(total) : '—'}</td>
          <td>{l.alerts.map((a) => <span key={a} className={'badge ' + DPGF_ALERT_TONE(a)}>{d.alert_labels[a] ?? a}</span>)}</td>
          <td><input type="checkbox" aria-label="Ligne validée" disabled={!w} checked={l.validated} onChange={(e) => patch(l, { validated: e.target.checked })} /></td></tr>;
      })}
      {!shown.length && <tr><td colSpan={10} className="empty">Aucune ligne.</td></tr>}</tbody></table></div>
      <p className="muted small">Le prix proposé vient de la bibliothèque (ouvrage le plus proche, à confirmer) ; les quantités du fichier sont reprises telles quelles. Une ligne n'est intégrée dans la copie complétée que si vous l'avez validée.</p></section>
    {modal === 'quote' && <ToQuote importId={d.id} onClose={() => setModal(null)} onDone={(qid) => nav(`/devis/${qid}`)} />}
    {modal === 'cctp' && d.tender_id && <LinkCctp importId={d.id} tenderId={d.tender_id} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
  </>;
}

function ToQuote({ importId, onClose, onDone }: { importId: string; onClose: () => void; onDone: (id: string) => void }) {
  const [b, setB] = useState({ client_id: '', title: '', only_validated: true });
  return <Modal title="Créer le devis depuis le DPGF" onClose={onClose}><div className="form-grid">
    <Field label="Client (acheteur) *" wide><ClientSelect value={b.client_id} onChange={(id) => setB({ ...b, client_id: id })} /></Field>
    <Field label="Objet *" wide><input value={b.title} onChange={(e) => setB({ ...b, title: e.target.value })} /></Field>
    <label className="check"><input type="checkbox" checked={b.only_validated} onChange={(e) => setB({ ...b, only_validated: e.target.checked })} /> Lignes validées uniquement</label></div>
    <div className="actions end"><ActionButton className="btn primary" disabled={!b.client_id || b.title.length < 2} action={async () => { const r = await api.post<{ quote_id: string }>(`/api/dpgf/${importId}/to-quote`, b); onDone(r.quote_id); }}>Créer le devis (brouillon)</ActionButton></div></Modal>;
}

function LinkCctp({ importId, tenderId, onClose, onDone }: { importId: string; tenderId: string; onClose: () => void; onDone: () => void }) {
  const [t] = useLoad(() => api.get<{ documents: { id: string; doc_type: string; original_name: string; articles: string }[] }>(`/api/tenders/${tenderId}`), [tenderId]);
  const [report, setReport] = useState<{ linked: number; unlinked: string[]; orphans: { article: string; page: number }[]; issues: { line: string; issues: string[] }[] } | null>(null);
  const docs = t?.documents.filter((x) => x.doc_type === 'CCTP' && Number(x.articles) > 0) ?? [];
  return <Modal title="Rapprochement DPGF ↔ CCTP" onClose={report ? onDone : onClose} wide>
    {!report && <>{!docs.length && <p className="alert warn">Aucun CCTP lu dans ce dossier : ajoutez le CCTP (PDF texte) dans les pièces.</p>}
      {docs.map((x) => <div key={x.id} className="actions"><span>{x.original_name} ({x.articles} articles)</span><ActionButton className="btn primary small" action={async () => setReport(await api.post(`/api/dpgf/${importId}/link-cctp`, { document_id: x.id }))}>Rapprocher</ActionButton></div>)}</>}
    {report && <>
      <p className="alert ok">{report.linked} ligne(s) rattachée(s) à un article du CCTP.</p>
      {report.unlinked.length > 0 && <><h3>Lignes du DPGF sans article CCTP ({report.unlinked.length})</h3><ul className="small">{report.unlinked.slice(0, 50).map((u, i) => <li key={i}>{u}</li>)}</ul></>}
      {report.orphans.length > 0 && <><h3>Articles du CCTP absents du DPGF ({report.orphans.length})</h3><p className="muted small">Prestations décrites mais non quantifiées : à signaler à l'acheteur (question) ou à intégrer.</p><ul className="small">{report.orphans.slice(0, 50).map((o, i) => <li key={i}>{o.article} (p. {o.page})</li>)}</ul></>}
      {report.issues.length > 0 && <><h3>Incohérences repérées</h3><ul className="small">{report.issues.slice(0, 50).map((x, i) => <li key={i}>{x.line} : {x.issues.join(' ; ')}</li>)}</ul></>}
      <div className="actions end"><button className="btn primary" onClick={onDone}>Fermer</button></div></>}
  </Modal>;
}
