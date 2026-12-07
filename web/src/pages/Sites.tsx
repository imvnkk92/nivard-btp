import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, fmtDate, fmtEur, fmtPct, qs } from '../api';
import { useSession } from '../session';
import ClientSelect from '../ClientSelect';
import { Badge, Field, Modal, PageHeader, Tabs, errorText, fieldErrors, toast, useLoad } from '../ui';
import { SITE_STATUS } from '../labels';

interface Row { id: string; code: string; name: string; status: string; city: string; planned_start: string | null; planned_end: string | null; progress_pct: string; client_name: string; manager_name: string | null;
  sale_ht?: string; is_late: boolean; late_tasks: string; open_reserves: string }

export default function Sites() {
  const { can } = useSession();
  const nav = useNavigate();
  const [view, setView] = useState<'liste' | 'kanban' | 'planning'>(() => { try { return (localStorage.getItem('sites.view') as 'liste') || 'liste'; } catch { return 'liste'; } });
  const [f, setF] = useState({ q: '', status: '' });
  const [rows, reload] = useLoad(() => api.get<{ rows: Row[] }>(`/api/sites?${qs(f)}`).then((r) => r.rows), [f.q, f.status]);
  const [creating, setCreating] = useState(false);
  useEffect(() => { try { localStorage.setItem('sites.view', view); } catch { /* stockage indisponible */ } }, [view]);
  const move = async (id: string, status: string) => { try { await api.patch(`/api/sites/${id}/status`, { status }); reload(); } catch (e) { toast.err(errorText(e)); } };
  return (
    <>
      <PageHeader title="Chantiers" sub={rows ? `${rows.length} chantier(s)` : ''} actions={can('sites.write') && <button className="btn primary" onClick={() => setCreating(true)}>+ Chantier</button>} />
      <Tabs tabs={[['liste', 'Liste'], ['kanban', 'Kanban'], ['planning', 'Planning']]} value={view} onChange={setView} />
      {view !== 'planning' && <div className="filters">
        <input className="search" placeholder="Code, nom, ville, client…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        {view === 'liste' && <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Tous les statuts</option>{Object.entries(SITE_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>}
      </div>}
      {view === 'liste' && <section className="card"><div className="table-wrap"><table className="table clickable"><thead><tr><th>Code</th><th>Chantier</th><th>Client</th><th>Dates prévues</th><th className="num">Avanc.</th>{can('prices.cost.read') && <th className="num">Vente HT</th>}<th>Statut</th></tr></thead><tbody>
        {rows?.map((r) => <tr key={r.id} onClick={() => nav(`/chantiers/${r.id}`)}><td><code>{r.code}</code></td><td>{r.name}<div className="mini">{r.city}{r.manager_name ? ` · ${r.manager_name}` : ''}</div></td><td>{r.client_name}</td>
          <td>{fmtDate(r.planned_start)} → {fmtDate(r.planned_end)}</td><td className="num">{fmtPct(r.progress_pct)}</td>{can('prices.cost.read') && <td className="num">{fmtEur(r.sale_ht)}</td>}
          <td><Badge map={SITE_STATUS} value={r.status} />{r.is_late && <span className="badge red">en retard</span>}{Number(r.late_tasks) > 0 && <span className="badge orange">{r.late_tasks} tâche(s) en retard</span>}{Number(r.open_reserves) > 0 && <span className="badge orange">{r.open_reserves} réserve(s)</span>}</td></tr>)}
        {rows && !rows.length && <tr><td colSpan={7} className="empty">Aucun chantier. Un chantier se crée à l'acceptation d'un devis, ou manuellement.</td></tr>}
      </tbody></table></div></section>}
      {view === 'kanban' && <div className="kanban">{Object.entries(SITE_STATUS).map(([st, [label]]) => <div key={st} className="kanban-col"
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const id = e.dataTransfer.getData('text/plain'); if (id && can('sites.write')) move(id, st); }}>
        <h3>{label} <span className="muted">{rows?.filter((r) => r.status === st).length ?? 0}</span></h3>
        {rows?.filter((r) => r.status === st).map((r) => <div key={r.id} className="kanban-card" draggable={can('sites.write')} onDragStart={(e) => e.dataTransfer.setData('text/plain', r.id)} onClick={() => nav(`/chantiers/${r.id}`)}>
          <strong>{r.code}</strong> {r.name}<div className="mini">{r.client_name} · {r.city}</div>
          <div className="bar"><span style={{ width: `${Math.min(100, Number(r.progress_pct))}%` }} /></div>
          {r.is_late && <span className="badge red">en retard</span>}
          {can('sites.write') && <select className="mini" value={r.status} onClick={(e) => e.stopPropagation()} onChange={(e) => move(r.id, e.target.value)} aria-label="Changer le statut">{Object.entries(SITE_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>}
        </div>)}
      </div>)}</div>}
      {view === 'planning' && <Planning />}
      {creating && <SiteForm onClose={() => setCreating(false)} onSaved={(id) => nav(`/chantiers/${id}`)} />}
    </>
  );
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return iso(d); };
const diff = (a: string, b: string) => Math.round((new Date(b + 'T12:00:00').getTime() - new Date(a + 'T12:00:00').getTime()) / 86400000);

function Planning() {
  const nav = useNavigate();
  const [start, setStart] = useState(() => { const d = new Date(); d.setDate(1); return iso(d); });
  const [weeks, setWeeks] = useState(13);
  const end = addDays(start, weeks * 7);
  const [data] = useLoad(() => api.get<{ sites: { id: string; code: string; name: string; status: string; planned_start: string | null; planned_end: string | null; progress_pct: string }[];
    tasks: { id: string; site_id: string; title: string; start_date: string | null; end_date: string | null; progress_pct: string; is_milestone: boolean }[] }>(`/api/sites/planning?from=${start}&to=${end}`), [start, weeks]);
  const total = diff(start, end);
  const pos = (s: string | null, e: string | null) => {
    if (!s && !e) return null;
    const a = Math.max(0, diff(start, s ?? e!)), b = Math.min(total, diff(start, e ?? s!) + 1);
    if (b <= 0 || a >= total) return null;
    return { left: `${(a / total) * 100}%`, width: `${Math.max(0.6, ((b - a) / total) * 100)}%` };
  };
  const months = useMemo(() => { const out: { label: string; left: number }[] = []; const d = new Date(start + 'T12:00:00'); d.setDate(1);
    while (iso(d) < end) { const l = diff(start, iso(d)); if (l >= 0) out.push({ label: d.toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' }), left: (l / total) * 100 }); d.setMonth(d.getMonth() + 1); } return out; }, [start, end, total]);
  const today = diff(start, iso(new Date()));
  return (
    <section className="card">
      <div className="filters">
        <button className="btn ghost small" onClick={() => setStart(addDays(start, -28))}>‹ 4 sem.</button>
        <input type="date" value={start} onChange={(e) => e.target.value && setStart(e.target.value)} />
        <button className="btn ghost small" onClick={() => setStart(addDays(start, 28))}>4 sem. ›</button>
        <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}><option value={6}>6 semaines</option><option value={13}>3 mois</option><option value={26}>6 mois</option><option value={52}>1 an</option></select>
        <span className="muted small">Les tâches et jalons se planifient dans la fiche du chantier.</span>
      </div>
      <div className="gantt">
        <div className="gantt-row gantt-head"><div className="label" /><div className="gantt-track gantt-months">{months.map((m) => <span key={m.label} style={{ left: `${m.left}%` }}>{m.label}</span>)}
          {today >= 0 && today <= total && <i className="gantt-today" style={{ left: `${(today / total) * 100}%` }} />}</div></div>
        {data?.sites.map((s) => { const p = pos(s.planned_start, s.planned_end); const tasks = data.tasks.filter((t) => t.site_id === s.id); return <div key={s.id}>
          <div className="gantt-row" onClick={() => nav(`/chantiers/${s.id}`)} style={{ cursor: 'pointer' }}><div className="label"><strong>{s.code}</strong> {s.name}</div>
            <div className="gantt-track">{p ? <div className={`gantt-bar site ${s.status}`} style={p} title={`${fmtDate(s.planned_start)} → ${fmtDate(s.planned_end)} · ${fmtPct(s.progress_pct)}`}><span style={{ width: `${Number(s.progress_pct)}%` }} /></div> : <span className="mini muted">dates non planifiées</span>}
              {today >= 0 && today <= total && <i className="gantt-today" style={{ left: `${(today / total) * 100}%` }} />}</div></div>
          {tasks.map((t) => { const tp = pos(t.start_date, t.end_date); const late = t.end_date && t.end_date < iso(new Date()) && Number(t.progress_pct) < 100; return <div key={t.id} className="gantt-row task">
            <div className="label mini">{t.is_milestone ? '◆ ' : '— '}{t.title}</div><div className="gantt-track">{tp && <div className={'gantt-bar' + (late ? ' late' : '') + (t.is_milestone ? ' milestone' : '')} style={tp} title={`${fmtDate(t.start_date)} → ${fmtDate(t.end_date)} · ${fmtPct(t.progress_pct)}`}><span style={{ width: `${Number(t.progress_pct)}%` }} /></div>}</div></div>; })}
        </div>; })}
        {data && !data.sites.length && <p className="empty">Aucun chantier sur la période.</p>}
      </div>
    </section>
  );
}

export interface SiteData { id?: string; name: string; client_id: string; site_type: string; trade_code: string | null; address_line1: string; address_line2: string; postal_code: string; city: string; access_notes: string;
  project_owner: string; project_manager: string; manager_id: string | null; status: string; planned_start: string | null; planned_end: string | null; actual_start: string | null; actual_end: string | null; reception_date: string | null; progress_pct: string; notes: string }

export function SiteForm({ site, onClose, onSaved }: { site?: SiteData; onClose: () => void; onSaved: (id: string) => void }) {
  const [s, setS] = useState<SiteData>(site ?? { name: '', client_id: '', site_type: '', trade_code: null, address_line1: '', address_line2: '', postal_code: '', city: '', access_notes: '', project_owner: '', project_manager: '',
    manager_id: null, status: 'preparation', planned_start: null, planned_end: null, actual_start: null, actual_end: null, reception_date: null, progress_pct: '0', notes: '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const t = (k: keyof SiteData) => ({ value: (s[k] as string) ?? '', onChange: (e: { target: { value: string } }) => setS({ ...s, [k]: e.target.value }) });
  const save = async () => {
    setErrs({});
    try { const r = await api[site?.id ? 'put' : 'post']<{ id: string }>(site?.id ? `/api/sites/${site.id}` : '/api/sites', s); toast.ok('Chantier enregistré.'); onSaved(r.id); }
    catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); }
  };
  return (
    <Modal title={site?.id ? 'Modifier le chantier' : 'Nouveau chantier'} onClose={onClose} wide>
      <div className="form-grid">
        <Field label="Nom du chantier *" error={errs.name} wide><input {...t('name')} autoFocus /></Field>
        <Field label="Client *" error={errs.client_id} wide><ClientSelect value={s.client_id} onChange={(id) => setS({ ...s, client_id: id })} /></Field>
        <Field label="Type de chantier"><input {...t('site_type')} placeholder="ex. Rénovation, entretien…" /></Field>
        <Field label="Adresse" wide><input {...t('address_line1')} /></Field>
        <Field label="Code postal"><input {...t('postal_code')} /></Field><Field label="Ville"><input {...t('city')} /></Field>
        <Field label="Maître d'ouvrage"><input {...t('project_owner')} /></Field><Field label="Maître d'œuvre"><input {...t('project_manager')} /></Field>
        <Field label="Début prévu"><input type="date" {...t('planned_start')} /></Field><Field label="Fin prévue" error={errs.planned_end}><input type="date" {...t('planned_end')} /></Field>
        <Field label="Début réel"><input type="date" {...t('actual_start')} /></Field><Field label="Fin réelle"><input type="date" {...t('actual_end')} /></Field>
        <Field label="Réception"><input type="date" {...t('reception_date')} /></Field><Field label="Avancement physique %"><input inputMode="decimal" {...t('progress_pct')} /></Field>
        <Field label="Statut"><select {...t('status')}>{Object.entries(SITE_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Accès, contraintes" wide><textarea rows={2} {...t('access_notes')} /></Field>
        <Field label="Notes" wide><textarea rows={2} {...t('notes')} /></Field>
      </div>
      <div className="actions end"><button className="btn ghost" onClick={onClose}>Annuler</button><button className="btn primary" onClick={save}>Enregistrer</button></div>
    </Modal>
  );
}


