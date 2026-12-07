import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDate, fmtEur, fmtNum, fmtPct } from '../api';
import { useSession } from '../session';
import { ActionButton, Badge, Field, Kpi, Modal, PageHeader, Tabs, errorText, toast, useLoad } from '../ui';
import { CATEGORIES, ENTRY_KIND, PO_STATUS, SITE_STATUS, TS_STATUS } from '../labels';
import { SiteForm, type SiteData } from './Sites';

type Money = Record<string, string>;
interface Finance { budget: Money; real: Money; engaged_open: Money; totals: Record<string, string | null>; hours: { prevues: string; declarees: string; validees: string }; alerts: { code: string; message: string; level: 'warn' | 'err' }[] }
interface Task { id: string; title: string; start_date: string | null; end_date: string | null; planned_hours: string; progress_pct: string; is_milestone: boolean; assignee: string; sort: number }
interface Site extends SiteData { id: string; code: string; client_name: string; quote_id: string | null; quote_number: string | null; manager_name: string | null; tasks: Task[];
  budget_lines: { id: string; source: string; category: string; amount: string; hours: string; label: string; amendment_number: string | null; created_at: string }[];
  finance: Finance | null; delays: { site_late: boolean; late_tasks: { id: string; title: string; end_date: string }[] }; entry_counts: Record<string, string> }
type Tab = 'synthese' | 'taches' | 'heures' | 'depenses' | 'journal' | 'situations' | 'achats' | 'documents';
const COST_CATS = ['materiau', 'main_oeuvre', 'materiel', 'transport', 'evacuation', 'sous_traitance', 'frais'];

export default function SiteDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const cost = can('prices.cost.read');
  const [s, reload] = useLoad(() => api.get<Site>(`/api/sites/${id}`), [id]);
  const [tab, setTab] = useState<Tab>('synthese');
  const [editing, setEditing] = useState(false);
  if (!s) return <p className="muted">Chargement…</p>;
  const tabs: [Tab, string][] = [['synthese', 'Synthèse'], ['taches', `Planning (${s.tasks.length})`], ['heures', 'Heures'], ...(cost ? [['depenses', 'Dépenses'] as [Tab, string]] : []),
    ['journal', 'Journal & photos'], ...(can('invoices.read') ? [['situations', 'Situations & factures'] as [Tab, string]] : []), ...(can('purchases.read') ? [['achats', 'Achats'] as [Tab, string]] : []), ['documents', 'Documents']];
  return (
    <>
      <PageHeader title={`${s.code} – ${s.name}`} sub={<>{s.client_name} · {[s.address_line1, s.postal_code, s.city].filter(Boolean).join(' ')}{s.quote_id && <> · Devis <Link to={`/devis/${s.quote_id}`}>{s.quote_number}</Link></>}</>}
        actions={<><Link className="btn ghost" to="/chantiers">‹ Chantiers</Link><Badge map={SITE_STATUS} value={s.status} />{can('sites.write') && <button className="btn" onClick={() => setEditing(true)}>Modifier</button>}</>} />
      {s.delays.site_late && <p className="alert err">Chantier en retard : fin prévue le {fmtDate(s.planned_end)}.</p>}
      {s.delays.late_tasks.length > 0 && <p className="alert warn">{s.delays.late_tasks.length} tâche(s) en retard : {s.delays.late_tasks.map((t) => t.title).join(', ')}.</p>}
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'synthese' && <Synthese s={s} reload={reload} />}
      {tab === 'taches' && <TasksTab s={s} reload={reload} />}
      {tab === 'heures' && <SiteHours siteId={s.id} />}
      {tab === 'depenses' && <Expenses siteId={s.id} onChange={reload} />}
      {tab === 'journal' && <Journal siteId={s.id} />}
      {tab === 'situations' && <Situations s={s} />}
      {tab === 'achats' && <SitePurchases siteId={s.id} />}
      {tab === 'documents' && <SiteDocs s={s} />}
      {editing && <SiteForm site={s} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
    </>
  );
}

function Synthese({ s, reload }: { s: Site; reload: () => void }) {
  const { can } = useSession();
  const f = s.finance;
  const [adjust, setAdjust] = useState(false);
  return (
    <>
      <div className="kpis">
        <Kpi label="Avancement physique" value={fmtPct(s.progress_pct)} sub={`${fmtDate(s.planned_start)} → ${fmtDate(s.planned_end)}`} />
        {f && <><Kpi label="Vente HT (marché)" value={fmtEur(f.totals.sale)} sub={`facturé ${fmtEur(f.totals.invoiced_ht)} (${fmtPct(f.totals.financial_progress_pct)})`} />
          <Kpi label="Marge prévue" value={fmtEur(f.totals.forecast_margin)} tone={Number(f.totals.uncosted_sale_ht) > 0 ? 'warn' : undefined} sub={Number(f.totals.uncosted_sale_ht) > 0 ? 'surestimée : budget incomplet' : fmtPct(f.totals.forecast_margin_pct)} />
          <Kpi label="Marge projetée" value={fmtEur(f.totals.projected_margin)} tone={Number(f.totals.projected_margin) < Number(f.totals.forecast_margin) * 0.9 ? 'warn' : undefined} sub={`coût projeté ${fmtEur(f.totals.projected_cost)}`} />
          <Kpi label="Encaissé TTC" value={fmtEur(f.totals.cashed_ttc)} /></>}
        <Kpi label="Heures" value={`${fmtNum(f?.hours.validees ?? 0, 1)} h`} sub={f ? `validées / ${fmtNum(f.hours.prevues, 1)} h prévues · ${fmtNum(f.hours.declarees, 1)} h à valider` : ''} />
      </div>
      {f?.alerts.map((a, i) => <p key={i} className={'alert ' + a.level}>{a.message}</p>)}
      {f && <section className="card">
        <div className="card-head"><h2>Budget / réel</h2>{can('sites.write') && <button className="btn small" onClick={() => setAdjust(true)}>Ajuster le budget…</button>}</div>
        <div className="table-wrap"><table className="table finance-table"><thead><tr><th>Poste</th><th className="num">Budget</th><th className="num">Réel</th><th className="num">Engagé non facturé</th><th className="num">Écart</th></tr></thead><tbody>
          {COST_CATS.map((k) => { const b = Number(f.budget[k] ?? 0), r = Number(f.real[k] ?? 0), e = Number(f.engaged_open[k] ?? 0); if (!b && !r && !e) return null;
            return <tr key={k} className={r > b && b > 0 ? 'over' : ''}><td>{CATEGORIES[k]}</td><td className="num">{fmtEur(b)}</td><td className="num">{fmtEur(r)}</td><td className="num">{fmtEur(e)}</td><td className="num">{fmtEur(b - r - e)}</td></tr>; })}
          <tr className="sub"><td><strong>Total coûts</strong></td><td className="num">{fmtEur(f.totals.budget_cost)}</td><td className="num">{fmtEur(f.totals.real_cost)}</td><td className="num">{fmtEur(Number(f.totals.engaged) - Number(f.totals.real_cost))}</td><td className="num">{fmtEur(f.totals.remaining_to_engage)} à engager</td></tr>
        </tbody></table></div>
        {s.budget_lines.length > 0 && <details><summary className="muted small">Origine du budget ({s.budget_lines.length} ligne(s))</summary><table className="table compact"><tbody>
          {s.budget_lines.map((b) => <tr key={b.id}><td>{fmtDate(b.created_at)}</td><td>{b.source === 'ajustement' ? 'Ajustement' : b.amendment_number ? `Avenant ${b.amendment_number}` : 'Devis'}</td><td>{CATEGORIES[b.category]}</td><td>{b.label}</td><td className="num">{fmtEur(b.amount)}</td></tr>)}</tbody></table></details>}
      </section>}
      {!f && <p className="muted">Les montants financiers sont réservés aux profils autorisés.</p>}
      <section className="card"><h2>Informations</h2><dl className="kv">
        <dt>Maître d'ouvrage</dt><dd>{s.project_owner || '—'}</dd><dt>Maître d'œuvre</dt><dd>{s.project_manager || '—'}</dd><dt>Conducteur</dt><dd>{s.manager_name ?? '—'}</dd>
        <dt>Dates réelles</dt><dd>{fmtDate(s.actual_start)} → {fmtDate(s.actual_end)}</dd><dt>Réception</dt><dd>{fmtDate(s.reception_date)}</dd>
        <dt>Accès</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{s.access_notes || '—'}</dd><dt>Notes</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{s.notes || '—'}</dd></dl></section>
      {adjust && <Modal title="Ajustement de budget" onClose={() => setAdjust(false)}><BudgetForm siteId={s.id} onDone={() => { setAdjust(false); reload(); }} /></Modal>}
    </>
  );
}

function BudgetForm({ siteId, onDone }: { siteId: string; onDone: () => void }) {
  const [b, setB] = useState({ category: 'materiau', amount: '', hours: '', label: '' });
  return <><div className="form-grid">
    <Field label="Poste"><select value={b.category} onChange={(e) => setB({ ...b, category: e.target.value })}>{[...COST_CATS, 'vente'].map((k) => <option key={k} value={k}>{CATEGORIES[k]}</option>)}</select></Field>
    <Field label="Montant (+ ou −)"><input inputMode="decimal" value={b.amount} onChange={(e) => setB({ ...b, amount: e.target.value })} /></Field>
    {b.category === 'main_oeuvre' && <Field label="Heures (+ ou −)"><input inputMode="decimal" value={b.hours} onChange={(e) => setB({ ...b, hours: e.target.value })} /></Field>}
    <Field label="Motif *" wide><input value={b.label} onChange={(e) => setB({ ...b, label: e.target.value })} /></Field></div>
    <p className="muted small">L'ajustement est tracé dans le journal ; le budget d'origine reste visible.</p>
    <div className="actions end"><ActionButton className="btn primary" action={async () => { await api.post(`/api/sites/${siteId}/budget`, b); onDone(); }} ok="Budget ajusté.">Enregistrer</ActionButton></div></>;
}

function TasksTab({ s, reload }: { s: Site; reload: () => void }) {
  const { can } = useSession();
  const empty = { title: '', start_date: '', end_date: '', planned_hours: '0', progress_pct: '0', is_milestone: false, assignee: '', sort: s.tasks.length };
  const [edit, setEdit] = useState<(typeof empty & { id?: string }) | null>(null);
  const save = async () => {
    if (!edit) return;
    try { if (edit.id) await api.put(`/api/sites/${s.id}/tasks/${edit.id}`, edit); else await api.post(`/api/sites/${s.id}/tasks`, edit); setEdit(null); reload(); toast.ok('Tâche enregistrée.'); }
    catch (e) { toast.err(errorText(e)); }
  };
  const today = new Date().toISOString().slice(0, 10);
  return (
    <section className="card">
      <div className="card-head"><h2>Tâches et jalons</h2>{can('sites.write') && <button className="btn small primary" onClick={() => setEdit(empty)}>+ Tâche / jalon</button>}</div>
      <div className="table-wrap"><table className="table"><thead><tr><th>Tâche</th><th>Début</th><th>Fin</th><th className="num">Heures prév.</th><th>Équipe</th><th className="num">Avanc.</th><th></th></tr></thead><tbody>
        {s.tasks.map((t) => <tr key={t.id} className={t.end_date && t.end_date < today && Number(t.progress_pct) < 100 ? 'over' : ''}>
          <td>{t.is_milestone ? '◆ ' : ''}{t.title}</td><td>{fmtDate(t.start_date)}</td><td>{fmtDate(t.end_date)}</td><td className="num">{fmtNum(t.planned_hours, 1)}</td><td>{t.assignee}</td>
          <td className="num">{can('sites.write') ? <select value={String(Math.round(Number(t.progress_pct) / 10) * 10)} onChange={async (e) => { await api.put(`/api/sites/${s.id}/tasks/${t.id}`, { ...t, progress_pct: e.target.value }); reload(); }}>
            {[0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((p) => <option key={p} value={p}>{p} %</option>)}</select> : fmtPct(t.progress_pct)}</td>
          <td className="row-actions">{can('sites.write') && <><button className="btn ghost small" onClick={() => setEdit({ ...t, start_date: t.start_date ?? '', end_date: t.end_date ?? '' })}>Modifier</button>
            <ActionButton className="btn ghost small" confirmText="Supprimer cette tâche ?" action={async () => { await api.del(`/api/sites/${s.id}/tasks/${t.id}`); reload(); }}>✕</ActionButton></>}</td></tr>)}
        {!s.tasks.length && <tr><td colSpan={7} className="empty">Aucune tâche. Le planning général affiche les tâches datées.</td></tr>}
      </tbody></table></div>
      {edit && <Modal title={edit.id ? 'Modifier la tâche' : 'Nouvelle tâche'} onClose={() => setEdit(null)}><div className="form-grid">
        <Field label="Intitulé *" wide><input autoFocus value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
        <Field label="Début"><input type="date" value={edit.start_date} onChange={(e) => setEdit({ ...edit, start_date: e.target.value })} /></Field>
        <Field label="Fin"><input type="date" value={edit.end_date} onChange={(e) => setEdit({ ...edit, end_date: e.target.value })} /></Field>
        <Field label="Heures prévues"><input inputMode="decimal" value={edit.planned_hours} onChange={(e) => setEdit({ ...edit, planned_hours: e.target.value })} /></Field>
        <Field label="Avancement %"><input inputMode="decimal" value={edit.progress_pct} onChange={(e) => setEdit({ ...edit, progress_pct: e.target.value })} /></Field>
        <Field label="Équipe / intervenant"><input value={edit.assignee} onChange={(e) => setEdit({ ...edit, assignee: e.target.value })} /></Field>
        <label className="check"><input type="checkbox" checked={edit.is_milestone} onChange={(e) => setEdit({ ...edit, is_milestone: e.target.checked })} /> Jalon</label></div>
        <div className="actions end"><button className="btn primary" onClick={save}>Enregistrer</button></div></Modal>}
    </section>
  );
}

function SiteHours({ siteId }: { siteId: string }) {
  const { can } = useSession();
  const [rows] = useLoad(() => (can('timesheets.write') ? api.get<{ id: string; work_date: string; employee_name: string; hours_normal: string; hours_overtime: string; hours_travel: string; task_title: string | null; task_label: string; status: string; cost?: string }[]>(`/api/timesheets?site_id=${siteId}`) : Promise.resolve([])), [siteId]);
  const tot = (rows ?? []).filter((r) => r.status !== 'refuse').reduce((a, r) => a + Number(r.hours_normal) + Number(r.hours_overtime) + Number(r.hours_travel), 0);
  return <section className="card"><div className="card-head"><h2>Heures pointées ({fmtNum(tot, 1)} h)</h2><Link className="btn small" to={`/heures?site_id=${siteId}`}>Saisir / valider</Link></div>
    <div className="table-wrap"><table className="table"><thead><tr><th>Date</th><th>Salarié</th><th>Tâche</th><th className="num">Norm.</th><th className="num">Sup.</th><th className="num">Trajet</th>{can('prices.cost.read') && <th className="num">Coût</th>}<th>Statut</th></tr></thead><tbody>
      {rows?.map((r) => <tr key={r.id}><td>{fmtDate(r.work_date)}</td><td>{r.employee_name}</td><td>{r.task_title ?? r.task_label}</td><td className="num">{fmtNum(r.hours_normal)}</td><td className="num">{fmtNum(r.hours_overtime)}</td><td className="num">{fmtNum(r.hours_travel)}</td>
        {can('prices.cost.read') && <td className="num">{fmtEur(r.cost)}</td>}<td><Badge map={TS_STATUS} value={r.status} /></td></tr>)}
      {rows && !rows.length && <tr><td colSpan={8} className="empty">Aucune heure.</td></tr>}</tbody></table></div></section>;
}

function Expenses({ siteId, onChange }: { siteId: string; onChange: () => void }) {
  const { can } = useSession();
  const [rows, reload] = useLoad(() => api.get<{ id: string; category: string; label: string; amount_ht: string; spent_on: string; supplier_name: string | null; source: string }[]>(`/api/sites/${siteId}/expenses`), [siteId]);
  const [b, setB] = useState({ category: 'materiau', label: '', amount_ht: '', spent_on: new Date().toISOString().slice(0, 10) });
  return <section className="card"><h2>Dépenses du chantier</h2>
    <p className="muted small">Les factures fournisseurs affectées au chantier apparaissent automatiquement. Ajoutez ici les dépenses directes (petits achats, frais…).</p>
    {can('sites.write') && <div className="filters">
      <select value={b.category} onChange={(e) => setB({ ...b, category: e.target.value })}>{['materiau', 'materiel', 'transport', 'evacuation', 'sous_traitance', 'frais'].map((k) => <option key={k} value={k}>{CATEGORIES[k]}</option>)}</select>
      <input placeholder="Libellé" value={b.label} onChange={(e) => setB({ ...b, label: e.target.value })} />
      <input placeholder="Montant HT" inputMode="decimal" style={{ width: 110 }} value={b.amount_ht} onChange={(e) => setB({ ...b, amount_ht: e.target.value })} />
      <input type="date" value={b.spent_on} onChange={(e) => setB({ ...b, spent_on: e.target.value })} />
      <ActionButton className="btn primary small" action={async () => { await api.post(`/api/sites/${siteId}/expenses`, b); setB({ ...b, label: '', amount_ht: '' }); reload(); onChange(); }} ok="Dépense ajoutée.">Ajouter</ActionButton></div>}
    <div className="table-wrap"><table className="table"><thead><tr><th>Date</th><th>Poste</th><th>Libellé</th><th>Fournisseur</th><th className="num">HT</th><th></th></tr></thead><tbody>
      {rows?.map((r) => <tr key={r.source + r.id}><td>{fmtDate(r.spent_on)}</td><td>{CATEGORIES[r.category]}</td><td>{r.label}{r.source === 'facture_fournisseur' && <span className="badge blue">facture fournisseur</span>}</td><td>{r.supplier_name}</td><td className="num">{fmtEur(r.amount_ht)}</td>
        <td>{r.source === 'depense' && can('sites.write') && <ActionButton className="btn ghost small" confirmText="Supprimer cette dépense ?" action={async () => { await api.del(`/api/sites/${siteId}/expenses/${r.id}`); reload(); onChange(); }}>✕</ActionButton>}</td></tr>)}
      {rows && !rows.length && <tr><td colSpan={6} className="empty">Aucune dépense.</td></tr>}</tbody></table></div></section>;
}

interface Entry { id: string; kind: string; title: string; body: string; entry_date: string; phase: string | null; doc_category: string; include_doe: boolean; location: string; status: string | null; lifted_at: string | null; file_id: string | null; original_name: string | null; mime_type: string | null; author_name: string | null }
function Journal({ siteId }: { siteId: string }) {
  const { can } = useSession();
  const [kind, setKind] = useState('');
  const [rows, reload] = useLoad(() => api.get<Entry[]>(`/api/sites/${siteId}/entries${kind ? `?kind=${kind}` : ''}`), [siteId, kind]);
  const [b, setB] = useState({ kind: 'compte_rendu', title: '', body: '', entry_date: new Date().toISOString().slice(0, 10), phase: '', doc_category: '', include_doe: false, location: '' });
  const [file, setFile] = useState<File | null>(null);
  const submit = async () => {
    const fd = new FormData();
    Object.entries(b).forEach(([k, v]) => { if (v !== '' && v !== null) fd.append(k, String(v)); });
    if (file) fd.append('file', file);
    await api.post(`/api/sites/${siteId}/entries`, fd);
    setB({ ...b, title: '', body: '', location: '' }); setFile(null); reload();
  };
  const needsFile = b.kind === 'photo' || b.kind === 'document';
  return <>
    {can('sites.write') && <section className="card"><h2>Nouvelle entrée</h2><div className="form-grid">
      <Field label="Type"><select value={b.kind} onChange={(e) => setB({ ...b, kind: e.target.value })}>{Object.entries(ENTRY_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Date"><input type="date" value={b.entry_date} onChange={(e) => setB({ ...b, entry_date: e.target.value })} /></Field>
      {b.kind === 'photo' && <Field label="Phase"><select value={b.phase} onChange={(e) => setB({ ...b, phase: e.target.value })}><option value="">—</option><option value="avant">Avant</option><option value="pendant">Pendant</option><option value="apres">Après</option></select></Field>}
      {b.kind === 'document' && <Field label="Catégorie"><input value={b.doc_category} placeholder="ex. Fiche technique, PV d'essai, notice…" onChange={(e) => setB({ ...b, doc_category: e.target.value })} /></Field>}
      {b.kind === 'reserve' && <Field label="Localisation"><input value={b.location} onChange={(e) => setB({ ...b, location: e.target.value })} /></Field>}
      <Field label="Titre" wide><input value={b.title} onChange={(e) => setB({ ...b, title: e.target.value })} /></Field>
      {!needsFile && <Field label="Texte" wide><textarea rows={3} value={b.body} onChange={(e) => setB({ ...b, body: e.target.value })} /></Field>}
      <Field label={needsFile ? 'Fichier *' : 'Pièce jointe'} wide><input type="file" accept={b.kind === 'photo' ? 'image/*' : 'image/*,application/pdf'} capture={b.kind === 'photo' ? 'environment' : undefined} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
      {(b.kind === 'document' || b.kind === 'photo') && <label className="check"><input type="checkbox" checked={b.include_doe} onChange={(e) => setB({ ...b, include_doe: e.target.checked })} /> À inclure dans le DOE</label>}
    </div><div className="actions end"><ActionButton className="btn primary" disabled={needsFile && !file} action={submit} ok="Entrée ajoutée.">Ajouter</ActionButton></div></section>}
    <section className="card"><div className="filters"><select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">Tout le journal</option>{Object.entries(ENTRY_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <div className="journal">{rows?.map((e) => <article key={e.id} className="card inner">
        <div className="card-head"><div><strong>{ENTRY_KIND[e.kind]}</strong>{e.phase && <span className="badge grey">{e.phase}</span>} {e.title} <span className="muted small">· {fmtDate(e.entry_date)} · {e.author_name}</span></div>
          <div className="actions">{e.kind === 'reserve' && <><span className={'badge ' + (e.status === 'levee' ? 'green' : 'orange')}>{e.status === 'levee' ? `levée le ${fmtDate(e.lifted_at)}` : 'ouverte'}</span>
            {can('sites.write') && <ActionButton className="btn small" action={async () => { await api.patch(`/api/sites/${siteId}/entries/${e.id}`, { lifted: e.status !== 'levee' }); reload(); }}>{e.status === 'levee' ? 'Rouvrir' : 'Lever'}</ActionButton>}</>}
            {e.file_id && can('sites.write') && <label className="check small"><input type="checkbox" checked={e.include_doe} onChange={async (x) => { await api.patch(`/api/sites/${siteId}/entries/${e.id}`, { include_doe: x.target.checked }); reload(); }} /> DOE</label>}
            <a className="btn ghost small" href={`/api/docs/sites/${siteId}/entries/${e.id}.pdf`} target="_blank">PDF</a>
            {can('sites.write') && <ActionButton className="btn ghost small" confirmText="Supprimer cette entrée ?" action={async () => { await api.del(`/api/sites/${siteId}/entries/${e.id}`); reload(); }}>✕</ActionButton>}</div></div>
        {e.location && <p className="muted small">Localisation : {e.location}</p>}
        {e.body && <p style={{ whiteSpace: 'pre-wrap' }}>{e.body}</p>}
        {e.file_id && (e.mime_type?.startsWith('image/') ? <a href={`/api/sites/${siteId}/entries/${e.id}/file`} target="_blank"><img className="thumb" src={`/api/sites/${siteId}/entries/${e.id}/file`} alt={e.title || 'photo'} loading="lazy" /></a>
          : <a href={`/api/sites/${siteId}/entries/${e.id}/file`} target="_blank">📎 {e.original_name}</a>)}
      </article>)}
      {rows && !rows.length && <p className="empty">Journal vide.</p>}</div></section>
  </>;
}

function Situations({ s }: { s: Site }) {
  const { can } = useSession();
  const nav = useNavigate();
  const [stmts, reload] = useLoad(() => api.get<{ id: string; rank: number; number: string | null; status: string; period_end: string | null; cumulative_ht: string; period_ht: string; invoice_id: string | null; invoice_number: string | null }[]>(`/api/statements?site_id=${s.id}`), [s.id]);
  const [invs] = useLoad(() => api.get<{ rows: { id: string; number: string | null; type: string; status: string; issue_date: string; total_ttc: string; balance: string }[] }>(`/api/invoices?site_id=${s.id}`).then((r) => r.rows), [s.id]);
  const [open, setOpen] = useState<string | null>(null);
  return <>
    <section className="card"><div className="card-head"><h2>États de situation</h2>{s.quote_id && can('invoices.write') && <ActionButton className="btn small primary" action={async () => { const r = await api.post<{ id: string }>('/api/statements', { site_id: s.id }); reload(); setOpen(r.id); }}>+ Nouvelle situation</ActionButton>}</div>
      {!s.quote_id && <p className="muted">Situations disponibles pour un chantier issu d'un devis accepté.</p>}
      <table className="table"><thead><tr><th>N°</th><th>Période au</th><th className="num">Cumul HT</th><th className="num">Période HT</th><th>Facture</th><th></th></tr></thead><tbody>
        {stmts?.map((x) => <tr key={x.id}><td>{x.number ?? `Situation ${x.rank} (brouillon)`}</td><td>{fmtDate(x.period_end)}</td><td className="num">{fmtEur(x.cumulative_ht)}</td><td className="num">{fmtEur(x.period_ht)}</td>
          <td>{x.invoice_id ? <Link to={`/factures/${x.invoice_id}`}>{x.invoice_number ?? 'brouillon'}</Link> : '—'}</td><td><button className="btn small" onClick={() => setOpen(x.id)}>{x.status === 'brouillon' ? 'Saisir' : 'Voir'}</button></td></tr>)}
        {stmts && !stmts.length && <tr><td colSpan={6} className="empty">Aucune situation.</td></tr>}</tbody></table></section>
    <section className="card"><h2>Factures du chantier</h2><table className="table clickable"><tbody>
      {invs?.map((i) => <tr key={i.id} onClick={() => nav(`/factures/${i.id}`)}><td>{i.number ?? 'Brouillon'}</td><td>{i.type}</td><td>{fmtDate(i.issue_date)}</td><td className="num">{fmtEur(i.total_ttc)}</td><td className="num">reste {fmtEur(i.balance)}</td></tr>)}
      {invs && !invs.length && <tr><td className="empty">Aucune facture.</td></tr>}</tbody></table></section>
    {open && <StatementEditor id={open} onClose={() => { setOpen(null); reload(); }} onInvoice={(iid) => nav(`/factures/${iid}`)} />}
  </>;
}

function StatementEditor({ id, onClose, onInvoice }: { id: string; onClose: () => void; onInvoice: (id: string) => void }) {
  const { can } = useSession();
  const [st, reload] = useLoad(() => api.get<{ id: string; rank: number; number: string | null; status: string; period_end: string | null; retention_pct: string; contract_ht: string; cumulative_ht: string; previous_ht: string; period_ht: string; invoice_id: string | null;
    lines: { quote_line_id: string; designation: string; unit_code: string; quantity: string; contract_ht: string; cumulative_pct: string; previous_pct: string; cumulative_ht: string; period_ht: string }[] }>(`/api/statements/${id}`), [id]);
  const [pcts, setPcts] = useState<Record<string, string>>({});
  const [period, setPeriod] = useState('');
  const [ret, setRet] = useState<string | null>(null);
  if (!st) return null;
  const draft = st.status === 'brouillon';
  const save = async () => { await api.put(`/api/statements/${id}`, { period_end: period || st.period_end || new Date().toISOString().slice(0, 10), retention_pct: ret ?? st.retention_pct,
    lines: st.lines.map((l) => ({ quote_line_id: l.quote_line_id, cumulative_pct: pcts[l.quote_line_id] ?? l.cumulative_pct })) }); setPcts({}); reload(); };
  return <Modal title={st.number ? `Situation ${st.number}` : `Situation n° ${st.rank} (brouillon)`} onClose={onClose} wide>
    <div className="filters"><label className="check">Période arrêtée au <input type="date" disabled={!draft} value={period || st.period_end || ''} onChange={(e) => setPeriod(e.target.value)} /></label>
      <label className="check">Retenue de garantie % <input style={{ width: 60 }} disabled={!draft} value={ret ?? st.retention_pct} onChange={(e) => setRet(e.target.value)} /></label></div>
    <div className="table-wrap" style={{ maxHeight: 420 }}><table className="table"><thead><tr><th>Désignation</th><th className="num">Marché HT</th><th className="num">Antérieur %</th><th className="num">Cumul %</th><th className="num">Cumul HT</th><th className="num">Période HT</th></tr></thead><tbody>
      {st.lines.map((l) => <tr key={l.quote_line_id}><td>{l.designation}</td><td className="num">{fmtEur(l.contract_ht)}</td><td className="num">{fmtPct(l.previous_pct)}</td>
        <td className="num">{draft ? <input className="num-in" style={{ width: 70 }} inputMode="decimal" value={pcts[l.quote_line_id] ?? Number(l.cumulative_pct).toString()} onChange={(e) => setPcts({ ...pcts, [l.quote_line_id]: e.target.value })} /> : fmtPct(l.cumulative_pct)}</td>
        <td className="num">{fmtEur(l.cumulative_ht)}</td><td className="num">{fmtEur(l.period_ht)}</td></tr>)}</tbody>
      <tfoot><tr><td><strong>Total</strong></td><td className="num">{fmtEur(st.contract_ht)}</td><td /><td /><td className="num">{fmtEur(st.cumulative_ht)}</td><td className="num"><strong>{fmtEur(st.period_ht)}</strong></td></tr></tfoot></table></div>
    {draft && Object.keys(pcts).length > 0 && <p className="alert warn">Enregistrez pour recalculer les montants.</p>}
    <div className="actions end">
      {draft && can('invoices.write') && <ActionButton className="btn" action={save} ok="Situation enregistrée.">Enregistrer</ActionButton>}
      {draft && can('invoices.write') && <ActionButton className="btn ghost" confirmText="Supprimer ce brouillon de situation ?" action={async () => { await api.del(`/api/statements/${id}`); onClose(); }}>Supprimer</ActionButton>}
      {draft && can('invoices.validate') && <ActionButton className="btn primary" confirmText="Valider la situation ? Elle sera numérotée et une facture de situation sera préparée (en brouillon)."
        action={async () => { if (Object.keys(pcts).length) await save(); const r = await api.post<{ invoice_id: string }>(`/api/statements/${id}/validate`); onInvoice(r.invoice_id); }}>Valider et préparer la facture</ActionButton>}
      {st.invoice_id && <button className="btn" onClick={() => onInvoice(st.invoice_id!)}>Voir la facture</button>}
    </div>
  </Modal>;
}

function SitePurchases({ siteId }: { siteId: string }) {
  const nav = useNavigate();
  const [rows] = useLoad(() => api.get<{ id: string; number: string | null; supplier_name: string; order_date: string; total_ht: string; status: string; invoiced_ht: string }[]>(`/api/purchases/orders?site_id=${siteId}`), [siteId]);
  return <section className="card"><div className="card-head"><h2>Commandes fournisseurs</h2><Link className="btn small" to={`/achats?site_id=${siteId}`}>Achats</Link></div>
    <table className="table clickable"><thead><tr><th>N°</th><th>Fournisseur</th><th>Date</th><th className="num">HT</th><th className="num">Facturé</th><th>Statut</th></tr></thead><tbody>
      {rows?.map((r) => <tr key={r.id} onClick={() => nav(`/achats/commandes/${r.id}`)}><td>{r.number ?? 'Brouillon'}</td><td>{r.supplier_name}</td><td>{fmtDate(r.order_date)}</td><td className="num">{fmtEur(r.total_ht)}</td><td className="num">{fmtEur(r.invoiced_ht)}</td><td><Badge map={PO_STATUS} value={r.status} /></td></tr>)}
      {rows && !rows.length && <tr><td colSpan={6} className="empty">Aucune commande.</td></tr>}</tbody></table></section>;
}

function SiteDocs({ s }: { s: Site }) {
  return <section className="card"><h2>Documents générés</h2>
    <p className="muted small">Documents PDF établis à partir des données du chantier. Relisez-les avant signature : l'application ne signe rien à votre place.</p>
    <div className="doc-list">
      <a className="btn" href={`/api/docs/sites/${s.id}/pv-reception.pdf`} target="_blank">PV de réception</a>
      <a className="btn" href={`/api/docs/sites/${s.id}/reserves.pdf`} target="_blank">Liste des réserves ({s.entry_counts.reserve ?? 0})</a>
      <a className="btn" href={`/api/docs/sites/${s.id}/doe.pdf`} target="_blank">DOE (documents cochés « DOE »)</a>
    </div></section>;
}
