import { useEffect, useState } from 'react';
import { api, fmtDateTime } from '../api';
import { PageHeader } from '../ui';

interface Row { id: number; at: string; action: string; entity: string | null; entity_id: string | null; details: object; ip: string | null; user_name: string | null }
const LABELS: Record<string, string> = {
  'auth.login': 'Connexion', 'auth.logout': 'Déconnexion', 'auth.login_failed': 'Échec de connexion', 'auth.password_changed': 'Mot de passe changé',
  'settings.update': 'Paramètres modifiés', 'settings.logo_update': 'Logo modifié', 'settings.logo_remove': 'Logo retiré',
  'user.create': 'Utilisateur créé', 'user.update': 'Utilisateur modifié', 'permissions.update': 'Droits modifiés',
  'vat_rate.create': 'Taux TVA ajouté', 'vat_rate.update': 'Taux TVA modifié', 'sequence.update': 'Numérotation modifiée', 'unit.create': 'Unité ajoutée',
};

export default function Audit() {
  const [data, setData] = useState<{ total: number; rows: Row[] } | null>(null);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  useEffect(() => { api.get<{ total: number; rows: Row[] }>(`/api/audit?page=${page}&pageSize=50${action ? `&action=${encodeURIComponent(action)}` : ''}`).then(setData); }, [page, action]);
  const pages = data ? Math.max(1, Math.ceil(data.total / 50)) : 1;
  return (
    <>
      <PageHeader title="Journal d'audit" sub="Historique inaltérable des actions importantes." />
      <section className="card">
        <div className="card-head">
          <select value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}>
            <option value="">Toutes les actions</option><option value="auth.">Connexions</option><option value="settings.">Paramètres</option><option value="user.">Utilisateurs</option><option value="permissions.">Droits</option>
          </select>
          <span className="muted">{data?.total ?? 0} évènement(s)</span>
        </div>
        <div className="table-wrap"><table className="table"><thead><tr><th>Date</th><th>Utilisateur</th><th>Action</th><th>Détails</th><th>IP</th></tr></thead><tbody>
          {data?.rows.map((r) => <tr key={r.id}><td>{fmtDateTime(r.at)}</td><td>{r.user_name ?? '—'}</td><td>{LABELS[r.action] ?? r.action}</td>
            <td className="details">{Object.keys(r.details).length ? JSON.stringify(r.details) : ''}</td><td className="muted">{r.ip}</td></tr>)}
        </tbody></table></div>
        <div className="pager"><button className="btn ghost small" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Précédent</button>
          <span>Page {page} / {pages}</span><button className="btn ghost small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Suivant ›</button></div>
      </section>
    </>
  );
}
