import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmtDate, qs } from '../api';
import { useSession } from '../session';
import { PageHeader } from '../ui';
import ImportDialog from '../ImportDialog';

export const KIND_LABELS: Record<string, string> = {
  particulier: 'Particulier', entreprise: 'Entreprise', syndic: 'Syndic', architecte: 'Architecte', moe: 'Maître d\'œuvre',
  bailleur: 'Bailleur', collectivite: 'Collectivité', autre: 'Autre',
};
interface Row { id: string; kind: string; status: string; name: string; email: string; phone: string; postal_code: string; city: string; main_contact: string | null; next_reminder: string | null }

export default function Clients() {
  const { can } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ q: '', kind: '', status: '', archived: '0', sort: 'name', dir: 'asc', page: 1 });
  const [data, setData] = useState<{ total: number; rows: Row[] } | null>(null);
  const [importing, setImporting] = useState(false);
  const load = () => api.get<{ total: number; rows: Row[] }>(`/api/clients?${qs({ ...f, pageSize: 50 })}`).then(setData);
  useEffect(() => { const t = setTimeout(load, f.q ? 250 : 0); return () => clearTimeout(t); }, [f]);
  const pages = data ? Math.max(1, Math.ceil(data.total / 50)) : 1;
  const sortBy = (sort: string) => setF({ ...f, sort, dir: f.sort === sort && f.dir === 'asc' ? 'desc' : 'asc', page: 1 });
  const arrow = (s: string) => (f.sort === s ? (f.dir === 'asc' ? ' ▲' : ' ▼') : '');
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      <PageHeader title="Clients et prospects" sub={data ? `${data.total} fiche(s)` : ''} actions={<>
        <a className="btn" href="/api/clients/export.xlsx">Exporter Excel</a>
        {can('clients.write') && <button className="btn" onClick={() => setImporting(true)}>Importer</button>}
        {can('clients.write') && <Link className="btn primary" to="/clients/nouveau">+ Nouveau client</Link>}
      </>} />
      <section className="card">
        <div className="filters">
          <input className="search" placeholder="Nom, ville, contact, SIRET…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value, page: 1 })} autoFocus />
          <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, page: 1 })}><option value="">Tous les types</option>{Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}><option value="">Clients et prospects</option><option value="client">Clients</option><option value="prospect">Prospects</option></select>
          <label className="check"><input type="checkbox" checked={f.archived === '1'} onChange={(e) => setF({ ...f, archived: e.target.checked ? '1' : '0', page: 1 })} /> Archivés</label>
        </div>
        <div className="table-wrap"><table className="table clickable"><thead><tr>
          <th onClick={() => sortBy('name')}>Nom{arrow('name')}</th><th onClick={() => sortBy('kind')}>Type{arrow('kind')}</th><th>Contact principal</th>
          <th>Téléphone</th><th onClick={() => sortBy('city')}>Ville{arrow('city')}</th><th>Prochaine relance</th></tr></thead><tbody>
          {data?.rows.map((c) => <tr key={c.id} onClick={() => nav(`/clients/${c.id}`)}>
            <td><Link to={`/clients/${c.id}`} onClick={(e) => e.stopPropagation()}>{c.name}</Link>{c.status === 'prospect' && <span className="badge orange">prospect</span>}</td>
            <td>{KIND_LABELS[c.kind]}</td><td>{c.main_contact ?? '—'}</td><td>{c.phone ? <a href={`tel:${c.phone}`} onClick={(e) => e.stopPropagation()}>{c.phone}</a> : '—'}</td>
            <td>{[c.postal_code, c.city].filter(Boolean).join(' ') || '—'}</td>
            <td>{c.next_reminder ? <span className={'badge ' + (c.next_reminder < today ? 'red' : 'grey')}>{fmtDate(c.next_reminder)}</span> : ''}</td></tr>)}
          {data && data.rows.length === 0 && <tr><td colSpan={6} className="empty">Aucun client{f.q ? ' ne correspond à la recherche' : ' pour le moment'}.</td></tr>}
        </tbody></table></div>
        {pages > 1 && <div className="pager"><button className="btn ghost small" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>‹ Précédent</button>
          <span>Page {f.page} / {pages}</span><button className="btn ghost small" disabled={f.page >= pages} onClick={() => setF({ ...f, page: f.page + 1 })}>Suivant ›</button></div>}
      </section>
      {importing && <ImportDialog url="/api/clients/import" label="Importer des clients" onDone={load} onClose={() => setImporting(false)}
        help={<>Fichier Excel ou CSV (séparateur « ; » accepté), une ligne par client. Colonnes reconnues : Type, Statut, Nom, SIRET, TVA, E-mail, Téléphone, Adresse, Complément, Code postal, Ville, Pays, Notes, Contact nom, Contact fonction, Contact e-mail, Contact téléphone. Astuce : exportez la liste actuelle pour obtenir le bon modèle. Les doublons (même nom et code postal, ou même SIRET) sont ignorés.</>} />}
    </>
  );
}
