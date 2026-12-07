import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, fmtDate, fmtEur, fmtNum, qs } from '../api';
import { useSession } from '../session';
import { ActionButton, Badge, Field, Modal, PageHeader, Tabs, errorText, toast, useLoad } from '../ui';
import { TS_STATUS } from '../labels';

interface Emp { id: string; full_name: string; job_title: string; hourly_cost?: string; user_id: string | null; user_email: string | null; is_active: boolean }
interface SiteOpt { id: string; code: string; name: string; status: string }
interface Ts { id: string; work_date: string; employee_id: string; employee_name: string; site_id: string; site_code: string; site_name: string; task_id: string | null; task_title: string | null; task_label: string;
  hours_normal: string; hours_overtime: string; hours_travel: string; comment: string; status: string; cost?: string; validated_by_name: string | null; validation_comment?: string }
const today = () => new Date().toISOString().slice(0, 10);
const monday = () => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

export default function Timesheets() {
  const { can } = useSession();
  const [tab, setTab] = useState<'saisie' | 'validation' | 'salaries'>('saisie');
  const tabs: ['saisie' | 'validation' | 'salaries', string][] = [['saisie', 'Saisie rapide'], ...(can('timesheets.validate') ? [['validation', 'Validation & export'] as ['validation', string]] : []), ...(can('timesheets.validate') && can('prices.cost.read') ? [['salaries', 'Salariés'] as ['salaries', string]] : [])];
  return <>
    <PageHeader title="Heures" sub="Pointage par salarié, chantier et tâche. Le coût horaire est figé au moment de la saisie." />
    <Tabs tabs={tabs} value={tab} onChange={setTab} />
    {tab === 'saisie' && <QuickEntry />}
    {tab === 'validation' && <Validation />}
    {tab === 'salaries' && <Employees />}
  </>;
}

function QuickEntry() {
  const [sp] = useSearchParams();
  const [emps] = useLoad(() => api.get<Emp[]>('/api/employees'), []);
  const [sites] = useLoad(() => api.get<{ rows: SiteOpt[] }>('/api/sites?pageSize=500').then((r) => r.rows.filter((s) => s.status !== 'termine')), []);
  const [tasks, setTasks] = useState<{ id: string; title: string }[]>([]);
  const empty = { employee_id: '', site_id: sp.get('site_id') ?? '', work_date: today(), hours_normal: '7', hours_overtime: '0', hours_travel: '0', task_id: '', task_label: '', comment: '' };
  const [b, setB] = useState(() => { try { const saved = JSON.parse(localStorage.getItem('ts.last') ?? '{}'); return { ...empty, employee_id: saved.employee_id ?? '', site_id: empty.site_id || saved.site_id || '' }; } catch { return empty; } });
  const [mine, reload] = useLoad(() => (b.employee_id ? api.get<Ts[]>(`/api/timesheets?${qs({ employee_id: b.employee_id, from: monday() })}`) : Promise.resolve([] as Ts[])), [b.employee_id]);
  useEffect(() => { if (emps?.length === 1 && !b.employee_id) setB((x) => ({ ...x, employee_id: emps[0].id })); }, [emps]);
  useEffect(() => { if (b.site_id) api.get<{ tasks: { id: string; title: string }[] }>(`/api/sites/${b.site_id}`).then((s) => setTasks(s.tasks)).catch(() => setTasks([])); else setTasks([]); }, [b.site_id]);
  const submit = async () => {
    try {
      await api.post('/api/timesheets', { ...b, task_id: b.task_id || null });
      try { localStorage.setItem('ts.last', JSON.stringify({ employee_id: b.employee_id, site_id: b.site_id })); } catch { /* stockage indisponible */ }
      toast.ok('Heures enregistrées.'); reload();
    } catch (e) { toast.err(errorText(e)); }
  };
  const step = (k: 'hours_normal' | 'hours_overtime' | 'hours_travel', d: number) => setB({ ...b, [k]: String(Math.max(0, Math.min(24, Number(b[k] || 0) + d))) });
  return <div className="split">
    <section className="card quick-entry"><h2>Déclarer des heures</h2>
      <Field label="Salarié"><select value={b.employee_id} onChange={(e) => setB({ ...b, employee_id: e.target.value })}><option value="">— Choisir —</option>{emps?.filter((e) => e.is_active).map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></Field>
      <Field label="Chantier"><select value={b.site_id} onChange={(e) => setB({ ...b, site_id: e.target.value, task_id: '' })}><option value="">— Choisir —</option>{sites?.map((s) => <option key={s.id} value={s.id}>{s.code} – {s.name}</option>)}</select></Field>
      <Field label="Date"><input type="date" value={b.work_date} max={today()} onChange={(e) => setB({ ...b, work_date: e.target.value })} /></Field>
      {tasks.length > 0 ? <Field label="Tâche"><select value={b.task_id} onChange={(e) => setB({ ...b, task_id: e.target.value })}><option value="">—</option>{tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field>
        : <Field label="Tâche (texte libre)"><input value={b.task_label} onChange={(e) => setB({ ...b, task_label: e.target.value })} /></Field>}
      {([['hours_normal', 'Heures normales'], ['hours_overtime', 'Heures sup.'], ['hours_travel', 'Trajet']] as const).map(([k, l]) => <div key={k} className="hours"><span>{l}</span>
        <button className="btn" type="button" onClick={() => step(k, -0.5)}>−</button><input inputMode="decimal" value={b[k]} onChange={(e) => setB({ ...b, [k]: e.target.value })} aria-label={l} /><button className="btn" type="button" onClick={() => step(k, 0.5)}>+</button></div>)}
      <Field label="Commentaire"><input value={b.comment} onChange={(e) => setB({ ...b, comment: e.target.value })} /></Field>
      <button className="btn primary block" disabled={!b.employee_id || !b.site_id} onClick={submit}>Enregistrer</button>
      {emps && !emps.length && <p className="alert warn">Aucun salarié : un responsable doit d'abord créer les fiches salariés.</p>}
    </section>
    <section className="card"><h2>Cette semaine</h2><table className="table compact"><tbody>
      {mine?.map((t) => <tr key={t.id}><td>{fmtDate(t.work_date)}</td><td>{t.site_code}</td><td className="num">{fmtNum(Number(t.hours_normal) + Number(t.hours_overtime) + Number(t.hours_travel), 2)} h</td><td><Badge map={TS_STATUS} value={t.status} /></td>
        <td>{t.status === 'declare' && <ActionButton className="btn ghost small" confirmText="Supprimer cette saisie ?" action={async () => { await api.del(`/api/timesheets/${t.id}`); reload(); }}>✕</ActionButton>}</td></tr>)}
      {mine && !mine.length && <tr><td className="empty">Aucune heure cette semaine.</td></tr>}</tbody></table>
      {mine && mine.length > 0 && <p className="muted small">Total : {fmtNum(mine.filter((t) => t.status !== 'refuse').reduce((a, t) => a + Number(t.hours_normal) + Number(t.hours_overtime) + Number(t.hours_travel), 0), 2)} h</p>}
    </section>
  </div>;
}

function Validation() {
  const { can } = useSession();
  const [sp] = useSearchParams();
  const [f, setF] = useState({ status: 'declare', from: '', to: '', site_id: sp.get('site_id') ?? '', employee_id: '' });
  const [rows, reload] = useLoad(() => api.get<Ts[]>(`/api/timesheets?${qs(f)}`), [f.status, f.from, f.to, f.site_id, f.employee_id]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [emps] = useLoad(() => api.get<Emp[]>('/api/employees'), []);
  const [sites] = useLoad(() => api.get<{ rows: SiteOpt[] }>('/api/sites?pageSize=500').then((r) => r.rows), []);
  const act = async (action: string) => {
    const comment = action === 'refuser' ? prompt('Motif du refus :') ?? '' : '';
    await api.post('/api/timesheets/validate', { ids: [...sel], action, comment }); setSel(new Set()); reload();
  };
  const exportUrl = `/api/timesheets/export.xlsx?${qs({ from: f.from || monday(), to: f.to || today(), status: f.status })}`;
  const total = (rows ?? []).reduce((a, t) => a + Number(t.hours_normal) + Number(t.hours_overtime) + Number(t.hours_travel), 0);
  return <section className="card">
    <div className="filters">
      <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Tous</option>{Object.entries(TS_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      <select value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">Tous les salariés</option>{emps?.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select>
      <select value={f.site_id} onChange={(e) => setF({ ...f, site_id: e.target.value })}><option value="">Tous les chantiers</option>{sites?.map((s) => <option key={s.id} value={s.id}>{s.code} – {s.name}</option>)}</select>
      <label className="check">Du <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label><label className="check">au <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
      <a className="btn ghost small" href={exportUrl}>Export Excel</a>
    </div>
    {sel.size > 0 && <div className="actions"><span>{sel.size} sélectionnée(s)</span><ActionButton className="btn primary small" action={() => act('valider')} ok="Heures validées.">Valider</ActionButton>
      <ActionButton className="btn small" action={() => act('refuser')} ok="Heures refusées.">Refuser</ActionButton><ActionButton className="btn ghost small" action={() => act('devalider')} ok="Validation annulée.">Dévalider</ActionButton></div>}
    <div className="table-wrap"><table className="table"><thead><tr><th><input type="checkbox" aria-label="Tout sélectionner" checked={!!rows?.length && sel.size === rows.length} onChange={(e) => setSel(e.target.checked ? new Set(rows?.map((r) => r.id)) : new Set())} /></th>
      <th>Date</th><th>Salarié</th><th>Chantier</th><th>Tâche</th><th className="num">Norm.</th><th className="num">Sup.</th><th className="num">Trajet</th>{can('prices.cost.read') && <th className="num">Coût</th>}<th>Statut</th></tr></thead><tbody>
      {rows?.map((t) => <tr key={t.id}><td><input type="checkbox" checked={sel.has(t.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(t.id); else n.delete(t.id); setSel(n); }} /></td>
        <td>{fmtDate(t.work_date)}</td><td>{t.employee_name}</td><td>{t.site_code}</td><td>{t.task_title ?? t.task_label}{t.comment && <div className="mini">{t.comment}</div>}</td>
        <td className="num">{fmtNum(t.hours_normal)}</td><td className="num">{fmtNum(t.hours_overtime)}</td><td className="num">{fmtNum(t.hours_travel)}</td>{can('prices.cost.read') && <td className="num">{fmtEur(t.cost)}</td>}
        <td><Badge map={TS_STATUS} value={t.status} />{t.validated_by_name && <div className="mini">{t.validated_by_name}</div>}</td></tr>)}
      {rows && !rows.length && <tr><td colSpan={10} className="empty">Aucune heure.</td></tr>}</tbody></table></div>
    <p className="muted small">Total affiché : {fmtNum(total, 2)} h. Les heures validées alimentent le coût réel de main-d'œuvre des chantiers.</p>
  </section>;
}

function Employees() {
  const [rows, reload] = useLoad(() => api.get<Emp[]>('/api/employees'), []);
  const [users] = useLoad(() => api.get<{ id: string; full_name: string; email: string }[]>('/api/users').catch(() => []), []);
  const [edit, setEdit] = useState<Partial<Emp> | null>(null);
  return <section className="card">
    <div className="card-head"><h2>Salariés</h2><button className="btn small primary" onClick={() => setEdit({ full_name: '', job_title: '', hourly_cost: '45', user_id: null, is_active: true })}>+ Salarié</button></div>
    <table className="table"><thead><tr><th>Nom</th><th>Poste</th><th className="num">Coût horaire chargé</th><th>Compte</th><th></th></tr></thead><tbody>
      {rows?.map((e) => <tr key={e.id} className={e.is_active ? '' : 'muted'}><td>{e.full_name}</td><td>{e.job_title}</td><td className="num">{fmtEur(e.hourly_cost)}</td><td>{e.user_email ?? '—'}</td><td><button className="btn ghost small" onClick={() => setEdit(e)}>Modifier</button></td></tr>)}
      {rows && !rows.length && <tr><td colSpan={5} className="empty">Aucun salarié.</td></tr>}</tbody></table>
    {edit && <Modal title={edit.id ? 'Modifier le salarié' : 'Nouveau salarié'} onClose={() => setEdit(null)}><div className="form-grid">
      <Field label="Nom *"><input autoFocus value={edit.full_name ?? ''} onChange={(e) => setEdit({ ...edit, full_name: e.target.value })} /></Field>
      <Field label="Poste"><input value={edit.job_title ?? ''} onChange={(e) => setEdit({ ...edit, job_title: e.target.value })} /></Field>
      <Field label="Coût horaire chargé (€) *" hint="Salaire + charges : utilisé pour le coût réel du chantier"><input inputMode="decimal" value={edit.hourly_cost ?? ''} onChange={(e) => setEdit({ ...edit, hourly_cost: e.target.value })} /></Field>
      <Field label="Compte utilisateur lié"><select value={edit.user_id ?? ''} onChange={(e) => setEdit({ ...edit, user_id: e.target.value || null })}><option value="">—</option>{(Array.isArray(users) ? users : []).map((u) => <option key={u.id} value={u.id}>{u.full_name} ({u.email})</option>)}</select></Field>
      <label className="check"><input type="checkbox" checked={edit.is_active ?? true} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} /> Actif</label></div>
      <p className="muted small">Un changement de coût horaire ne s'applique qu'aux heures saisies ensuite.</p>
      <div className="actions end"><ActionButton className="btn primary" action={async () => { if (edit.id) await api.put(`/api/employees/${edit.id}`, edit); else await api.post('/api/employees', edit); setEdit(null); reload(); }} ok="Salarié enregistré.">Enregistrer</ActionButton></div></Modal>}
  </section>;
}
