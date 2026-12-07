import { useEffect, useState } from 'react';
import { api } from './api';
import { errorText, toast } from './ui';
import { KIND_LABELS } from './pages/Clients';

export interface ClientOpt { id: string; name: string; kind: string; city?: string }

/**
 * Choix d'un client : recherche côté serveur (aucune limite de nombre de clients)
 * et création rapide sans quitter l'écran en cours.
 */
export default function ClientSelect({ value, onChange, required }: { value: string; onChange: (id: string, c?: ClientOpt) => void; required?: boolean }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ClientOpt[]>([]);
  const [selected, setSelected] = useState<ClientOpt | null>(null);
  const [creating, setCreating] = useState(false);
  const [nc, setNc] = useState({ name: '', kind: 'particulier' });

  useEffect(() => {
    const t = setTimeout(() => {
      api.get<{ rows: ClientOpt[] }>(`/api/clients?pageSize=100&sort=name&dir=asc${q ? `&q=${encodeURIComponent(q)}` : ''}`)
        .then((r) => setRows(r.rows)).catch((e) => toast.err(errorText(e)));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q]);
  // Client déjà choisi (ex. venant d'une autre page) : toujours affiché même s'il n'est pas dans la liste filtrée
  useEffect(() => {
    if (value && selected?.id !== value) api.get<ClientOpt>(`/api/clients/${value}`).then(setSelected).catch(() => {});
    if (!value) setSelected(null);
  }, [value]);

  const options = selected && !rows.some((r) => r.id === selected.id) ? [selected, ...rows] : rows;
  const create = async () => {
    try {
      const c = await api.post<ClientOpt>('/api/clients', { ...nc, status: 'client' });
      toast.ok('Client créé. Complétez sa fiche (adresse…) plus tard depuis le menu Clients.');
      setSelected(c); setCreating(false); setNc({ name: '', kind: 'particulier' }); setQ('');
      onChange(c.id, c);
    } catch (e) { toast.err(errorText(e)); }
  };

  if (creating) return <div className="client-select">
    <div className="filters" style={{ margin: 0 }}>
      <input autoFocus placeholder="Nom / raison sociale *" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} />
      <select value={nc.kind} onChange={(e) => setNc({ ...nc, kind: e.target.value })}>{Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <button type="button" className="btn primary small" disabled={!nc.name.trim()} onClick={create}>Créer</button>
      <button type="button" className="btn ghost small" onClick={() => setCreating(false)}>Annuler</button>
    </div>
  </div>;

  return <div className="client-select">
    <input placeholder="Rechercher un client…" value={q} onChange={(e) => setQ(e.target.value)} />
    <select required={required} value={value} onChange={(e) => { const c = options.find((x) => x.id === e.target.value); setSelected(c ?? null); onChange(e.target.value, c); }}>
      <option value="">— Choisir le client ({options.length}{options.length >= 100 ? '+, affinez la recherche' : ''}) —</option>
      {options.map((c) => <option key={c.id} value={c.id}>{c.name}{c.city ? ` – ${c.city}` : ''}</option>)}
    </select>
    <button type="button" className="btn ghost small" onClick={() => { setNc({ ...nc, name: q }); setCreating(true); }}>+ Nouveau client</button>
  </div>;
}
