import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDate, fmtDateTime } from '../api';
import { useSession } from '../session';
import { Field, PageHeader, errorText, fieldErrors, toast } from '../ui';
import { KIND_LABELS } from './Clients';

type C = Record<string, string>;
interface Detail extends Record<string, unknown> {
  id: string; name: string; is_archived: boolean;
  contacts: { id: string; full_name: string; job_title: string; email: string; phone: string; is_primary: boolean }[];
  site_addresses: { id: string; label: string; address_line1: string; address_line2: string; postal_code: string; city: string; access_notes: string }[];
  activities: { id: string; kind: string; body: string; due_date: string | null; done_at: string | null; created_at: string; author_name: string | null }[];
  attachments: { id: string; original_name: string; size_bytes: number; created_at: string }[];
}
const EMPTY: C = { kind: 'entreprise', status: 'client', name: '', siret: '', vat_number: '', email: '', phone: '', address_line1: '', address_line2: '', postal_code: '', city: '', country: 'France', payment_terms: '', notes: '' };
const ACT_LABELS: Record<string, string> = { note: 'Note', appel: 'Appel', compte_rendu: 'Compte rendu', relance: 'Relance' };

export default function ClientDetail() {
  const { id } = useParams();
  const isNew = id === 'nouveau';
  const nav = useNavigate();
  const { can } = useSession();
  const ro = !can('clients.write');
  const [d, setD] = useState<Detail | null>(null);
  const [f, setF] = useState<C>(EMPTY);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [dups, setDups] = useState<{ id: string; name: string; city: string }[]>([]);
  const [tab, setTab] = useState('suivi');
  const load = () => { if (!isNew) api.get<Detail>(`/api/clients/${id}`).then((x) => { setD(x); setF(Object.fromEntries(Object.keys(EMPTY).map((k) => [k, String(x[k] ?? '')])) as C); }); };
  useEffect(load, [id]);
  useEffect(() => {
    setDups([]);
    if (!f.name && !f.siret) return;
    const t = setTimeout(() => api.get<typeof dups>(`/api/clients/duplicates?name=${encodeURIComponent(f.name)}&siret=${encodeURIComponent(f.siret)}${isNew ? '' : `&exclude=${id}`}`).then(setDups).catch(() => {}), 400);
    return () => clearTimeout(t);
  }, [f.name, f.siret, id]);

  const save = async (e: FormEvent) => {
    e.preventDefault(); setErrs({});
    try {
      const r = isNew ? await api.post<{ id: string }>('/api/clients', f) : await api.put<{ id: string }>(`/api/clients/${id}`, f);
      toast.ok('Fiche client enregistrée.');
      if (isNew) nav(`/clients/${r.id}`, { replace: true }); else load();
    } catch (err) { setErrs(fieldErrors(err)); toast.err(errorText(err)); }
  };
  const archive = async () => { await api.post(`/api/clients/${id}/archive`, { archived: !d!.is_archived }); toast.ok(d!.is_archived ? 'Client réactivé.' : 'Client archivé.'); load(); };
  const inp = (k: string, label: string, o: { wide?: boolean; type?: string; area?: boolean } = {}) => (
    <Field key={k} label={label} error={errs[k]} wide={o.wide}>
      {o.area ? <textarea rows={3} value={f[k]} disabled={ro} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
        : <input type={o.type ?? 'text'} value={f[k]} disabled={ro} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}
    </Field>
  );

  return (
    <>
      <PageHeader title={isNew ? 'Nouveau client' : d?.name ?? '…'} sub={!isNew && d?.is_archived ? 'Fiche archivée' : undefined}
        actions={<><Link className="btn ghost" to="/clients">‹ Liste</Link>{!isNew && !ro && d && <button className="btn ghost" onClick={archive}>{d.is_archived ? 'Réactiver' : 'Archiver'}</button>}</>} />
      <form className="card" onSubmit={save}>
        {dups.length > 0 && <p className="alert warn">Fiche(s) similaire(s) déjà existante(s) : {dups.map((x, i) => <span key={x.id}>{i > 0 && ', '}<Link to={`/clients/${x.id}`}>{x.name}{x.city ? ` (${x.city})` : ''}</Link></span>)}</p>}
        <div className="form-grid">
          <Field label="Type"><select value={f.kind} disabled={ro} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Statut"><select value={f.status} disabled={ro} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="client">Client</option><option value="prospect">Prospect</option></select></Field>
          {inp('name', 'Nom / raison sociale *', { wide: true })}
          {inp('siret', 'SIRET / SIREN')}{inp('vat_number', 'N° TVA intracom.')}{inp('email', 'E-mail', { type: 'email' })}{inp('phone', 'Téléphone')}
          {inp('address_line1', 'Adresse de facturation', { wide: true })}{inp('address_line2', 'Complément', { wide: true })}
          {inp('postal_code', 'Code postal')}{inp('city', 'Ville')}{inp('country', 'Pays')}
          {inp('payment_terms', 'Conditions de règlement spécifiques', { wide: true, area: true })}{inp('notes', 'Notes', { wide: true, area: true })}
        </div>
        {!ro && <div className="actions end"><button className="btn primary">{isNew ? 'Créer le client' : 'Enregistrer'}</button></div>}
      </form>
      {!isNew && d && (
        <section className="card">
          <div className="tabs">{[['suivi', `Suivi (${d.activities.length})`], ['contacts', `Contacts (${d.contacts.length})`], ['adresses', `Adresses de chantier (${d.site_addresses.length})`], ['pj', `Pièces jointes (${d.attachments.length})`], ['historique', 'Devis / chantiers / factures']].map(([k, l]) =>
            <button key={k} className={'tab' + (tab === k ? ' active' : '')} onClick={() => setTab(k)}>{l}</button>)}</div>
          {tab === 'suivi' && <Activities d={d} ro={ro} reload={load} />}
          {tab === 'contacts' && <Contacts d={d} ro={ro} reload={load} />}
          {tab === 'adresses' && <Addresses d={d} ro={ro} reload={load} />}
          {tab === 'pj' && <Attachments d={d} ro={ro} reload={load} />}
          {tab === 'historique' && <p className="muted">Les devis, chantiers, factures et règlements de ce client apparaîtront ici à partir des lots 3 à 5.</p>}
        </section>
      )}
    </>
  );
}

function Activities({ d, ro, reload }: { d: Detail; ro: boolean; reload: () => void }) {
  const [n, setN] = useState({ kind: 'note', body: '', due_date: '' });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    try { await api.post(`/api/clients/${d.id}/activities`, n); setN({ kind: n.kind, body: '', due_date: '' }); reload(); } catch (err) { toast.err(errorText(err)); }
  };
  const done = async (aid: string, v: boolean) => { await api.patch(`/api/clients/${d.id}/activities/${aid}`, { done: v }); reload(); };
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      {!ro && <form className="activity-form" onSubmit={add}>
        <select value={n.kind} onChange={(e) => setN({ ...n, kind: e.target.value })}>{Object.entries(ACT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        {n.kind === 'relance' && <input type="date" required value={n.due_date} onChange={(e) => setN({ ...n, due_date: e.target.value })} aria-label="Date de relance" />}
        <textarea required rows={2} placeholder={n.kind === 'relance' ? 'Objet de la relance…' : 'Compte rendu, note, résumé d\'appel…'} value={n.body} onChange={(e) => setN({ ...n, body: e.target.value })} />
        <button className="btn primary">Ajouter</button>
      </form>}
      <ul className="timeline">
        {d.activities.map((a) => <li key={a.id} className={a.kind === 'relance' && !a.done_at ? (a.due_date! < today ? 'overdue' : 'todo') : ''}>
          <div className="tl-head"><span className="badge grey">{ACT_LABELS[a.kind]}</span>
            {a.kind === 'relance' && <span>prévue le <strong>{fmtDate(a.due_date)}</strong>{a.done_at ? ` — faite le ${fmtDate(a.done_at)}` : ''}</span>}
            <span className="muted small">{fmtDateTime(a.created_at)} · {a.author_name ?? '—'}</span>
            {a.kind === 'relance' && !ro && <label className="check"><input type="checkbox" checked={!!a.done_at} onChange={(e) => done(a.id, e.target.checked)} /> faite</label>}
          </div>
          <div className="tl-body">{a.body}</div>
        </li>)}
        {d.activities.length === 0 && <li className="empty">Aucun suivi pour le moment.</li>}
      </ul>
    </>
  );
}

function Contacts({ d, ro, reload }: { d: Detail; ro: boolean; reload: () => void }) {
  const blank = { full_name: '', job_title: '', email: '', phone: '', is_primary: false };
  const [n, setN] = useState(blank);
  const [edit, setEdit] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try { edit ? await api.put(`/api/clients/${d.id}/contacts/${edit}`, n) : await api.post(`/api/clients/${d.id}/contacts`, n); setN(blank); setEdit(null); reload(); } catch (err) { toast.err(errorText(err)); }
  };
  const del = async (cid: string) => { if (confirm('Supprimer ce contact ?')) { await api.del(`/api/clients/${d.id}/contacts/${cid}`); reload(); } };
  return (
    <>
      <div className="table-wrap"><table className="table"><thead><tr><th>Nom</th><th>Fonction</th><th>E-mail</th><th>Téléphone</th><th></th></tr></thead><tbody>
        {d.contacts.map((c) => <tr key={c.id}><td>{c.full_name}{c.is_primary && <span className="badge green">principal</span>}</td><td>{c.job_title}</td>
          <td>{c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}</td><td>{c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>}</td>
          <td className="row-actions">{!ro && <><button className="btn ghost small" onClick={() => { setEdit(c.id); setN({ full_name: c.full_name, job_title: c.job_title, email: c.email, phone: c.phone, is_primary: c.is_primary }); }}>Modifier</button>
            <button className="btn ghost small" onClick={() => del(c.id)}>Supprimer</button></>}</td></tr>)}
      </tbody></table></div>
      {!ro && <form className="inline-form" onSubmit={submit}>
        <input placeholder="Nom *" required value={n.full_name} onChange={(e) => setN({ ...n, full_name: e.target.value })} />
        <input placeholder="Fonction" value={n.job_title} onChange={(e) => setN({ ...n, job_title: e.target.value })} />
        <input placeholder="E-mail" type="email" value={n.email} onChange={(e) => setN({ ...n, email: e.target.value })} />
        <input placeholder="Téléphone" value={n.phone} onChange={(e) => setN({ ...n, phone: e.target.value })} />
        <label className="check"><input type="checkbox" checked={n.is_primary} onChange={(e) => setN({ ...n, is_primary: e.target.checked })} /> principal</label>
        <button className="btn">{edit ? 'Enregistrer' : 'Ajouter'}</button>{edit && <button type="button" className="btn ghost" onClick={() => { setEdit(null); setN(blank); }}>Annuler</button>}
      </form>}
    </>
  );
}

function Addresses({ d, ro, reload }: { d: Detail; ro: boolean; reload: () => void }) {
  const blank = { label: '', address_line1: '', address_line2: '', postal_code: '', city: '', access_notes: '' };
  const [n, setN] = useState(blank);
  const add = async (e: FormEvent) => { e.preventDefault(); try { await api.post(`/api/clients/${d.id}/addresses`, n); setN(blank); reload(); } catch (err) { toast.err(errorText(err)); } };
  const del = async (aid: string) => { if (confirm('Supprimer cette adresse ?')) { await api.del(`/api/clients/${d.id}/addresses/${aid}`); reload(); } };
  return (
    <>
      <div className="table-wrap"><table className="table"><thead><tr><th>Libellé</th><th>Adresse</th><th>Accès</th><th></th></tr></thead><tbody>
        {d.site_addresses.map((a) => <tr key={a.id}><td>{a.label || '—'}</td><td>{a.address_line1}{a.address_line2 && `, ${a.address_line2}`}, {a.postal_code} {a.city}</td><td className="muted">{a.access_notes}</td>
          <td>{!ro && <button className="btn ghost small" onClick={() => del(a.id)}>Supprimer</button>}</td></tr>)}
      </tbody></table></div>
      {!ro && <form className="inline-form" onSubmit={add}>
        <input placeholder="Libellé (ex. Résidence Les Lilas)" value={n.label} onChange={(e) => setN({ ...n, label: e.target.value })} />
        <input placeholder="Adresse *" required value={n.address_line1} onChange={(e) => setN({ ...n, address_line1: e.target.value })} />
        <input placeholder="Code postal" value={n.postal_code} onChange={(e) => setN({ ...n, postal_code: e.target.value })} />
        <input placeholder="Ville" value={n.city} onChange={(e) => setN({ ...n, city: e.target.value })} />
        <input placeholder="Accès (digicode, gardien…)" value={n.access_notes} onChange={(e) => setN({ ...n, access_notes: e.target.value })} />
        <button className="btn">Ajouter</button>
      </form>}
    </>
  );
}

function Attachments({ d, ro, reload }: { d: Detail; ro: boolean; reload: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const up = async (file: File) => {
    const fd = new FormData(); fd.append('file', file);
    try { await api.post(`/api/clients/${d.id}/attachments`, fd); toast.ok('Fichier ajouté.'); reload(); } catch (err) { toast.err(errorText(err)); }
  };
  const del = async (fid: string) => { if (confirm('Retirer ce fichier de la fiche ?')) { await api.del(`/api/clients/${d.id}/attachments/${fid}`); reload(); } };
  return (
    <>
      <ul className="files">{d.attachments.map((a) => <li key={a.id}><a href={`/api/clients/${d.id}/attachments/${a.id}`}>{a.original_name}</a>
        <span className="muted small"> · {(a.size_bytes / 1024).toFixed(0)} Ko · {fmtDate(a.created_at)}</span>{!ro && <button className="btn ghost small" onClick={() => del(a.id)}>Retirer</button>}</li>)}
        {d.attachments.length === 0 && <li className="empty">Aucune pièce jointe.</li>}</ul>
      {!ro && <><input ref={ref} type="file" accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx,.zip" hidden onChange={(e) => e.target.files?.[0] && up(e.target.files[0])} />
        <button className="btn" onClick={() => ref.current?.click()}>Ajouter un fichier (PDF, image, Excel, Word)</button></>}
    </>
  );
}
