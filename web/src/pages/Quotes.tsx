import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, fmtDate, fmtEur, qs } from '../api';
import { useSession } from '../session';
import ClientSelect from '../ClientSelect';
import { Badge, Field, Modal, PageHeader, errorText, toast } from '../ui';
import { QUOTE_STATUS, TEMPLATES } from '../labels';

interface Row { id: string; number: string; title: string; template: string; client_name: string; site_city: string; version: number; doc_date: string; total_ht: string; total_ttc: string; status: string; site_id: string | null; amendments: number }
interface ClientOpt { id: string; name: string; kind: string }

export default function Quotes() {
  const { can } = useSession();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [f, setF] = useState({ q: '', status: sp.get('status') ?? '', client_id: sp.get('client_id') ?? '', from: '', to: '', sort: 'number', dir: 'desc', page: 1 });
  const [data, setData] = useState<{ total: number; total_ht: string; rows: Row[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const load = () => api.get<typeof data>(`/api/quotes?${qs({ ...f, pageSize: 50 })}`).then(setData).catch((e) => toast.err(errorText(e)));
  useEffect(() => { const t = setTimeout(load, f.q ? 250 : 0); return () => clearTimeout(t); }, [f]);
  const pages = data ? Math.max(1, Math.ceil(data.total / 50)) : 1;
  const sortBy = (sort: string) => setF({ ...f, sort, dir: f.sort === sort && f.dir === 'desc' ? 'asc' : 'desc', page: 1 });
  return (
    <>
      <PageHeader title="Devis" sub={data ? `${data.total} devis${can('prices.cost.read') || can('dashboard.finance') ? ` · ${fmtEur(data.total_ht)} HT` : ''}` : ''}
        actions={can('quotes.write') && <button className="btn primary" onClick={() => setCreating(true)}>+ Nouveau devis</button>} />
      <section className="card">
        <div className="filters">
          <input className="search" placeholder="N°, objet, client, ville…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value, page: 1 })} autoFocus />
          <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}>
            <option value="">Tous les statuts</option>{['brouillon', 'envoye', 'accepte', 'refuse', 'expire', 'annule'].map((s) => <option key={s} value={s}>{QUOTE_STATUS[s][0]}</option>)}
          </select>
          <label className="check">Du <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, page: 1 })} /></label>
          <label className="check">au <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value, page: 1 })} /></label>
        </div>
        <div className="table-wrap"><table className="table clickable"><thead><tr>
          <th onClick={() => sortBy('number')}>N°</th><th>Objet</th><th onClick={() => sortBy('client')}>Client</th><th onClick={() => sortBy('date')}>Date</th>
          <th className="num" onClick={() => sortBy('total')}>Total HT</th><th className="num">TTC</th><th>Statut</th></tr></thead><tbody>
          {data?.rows.map((r) => <tr key={r.id} onClick={() => nav(`/devis/${r.id}`)}>
            <td><Link to={`/devis/${r.id}`} onClick={(e) => e.stopPropagation()}><code>{r.number}</code></Link>{r.version > 1 && <span className="mini"> V{r.version}</span>}</td>
            <td>{r.title}<div className="mini">{TEMPLATES[r.template]}{r.site_city ? ` · ${r.site_city}` : ''}{Number(r.amendments) ? ` · ${r.amendments} avenant(s)` : ''}</div></td>
            <td>{r.client_name}</td><td>{fmtDate(r.doc_date)}</td><td className="num">{fmtEur(r.total_ht)}</td><td className="num">{fmtEur(r.total_ttc)}</td>
            <td><Badge map={QUOTE_STATUS} value={r.status} />{r.site_id && <span className="badge green">chantier</span>}</td></tr>)}
          {data && !data.rows.length && <tr><td colSpan={7} className="empty">Aucun devis.</td></tr>}
        </tbody></table></div>
        {pages > 1 && <div className="pager"><button className="btn ghost small" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>‹</button><span>Page {f.page} / {pages}</span>
          <button className="btn ghost small" disabled={f.page >= pages} onClick={() => setF({ ...f, page: f.page + 1 })}>›</button></div>}
      </section>
      {creating && <NewQuote onClose={() => setCreating(false)} onCreated={(id) => nav(`/devis/${id}`)} defaultClient={f.client_id} />}
    </>
  );
}

export function NewQuote({ onClose, onCreated, defaultClient }: { onClose: () => void; onCreated: (id: string) => void; defaultClient?: string }) {
  const [addresses, setAddresses] = useState<{ id: string; label: string; address_line1: string; address_line2: string; postal_code: string; city: string }[]>([]);
  const [trades, setTrades] = useState<{ code: string; label: string }[]>([]);
  const [h, setH] = useState({ client_id: defaultClient ?? '', title: '', template: 'professionnel', trade_code: '', site_label: '', site_line1: '', site_line2: '', site_postal: '', site_city: '', contact_name: '' });
  useEffect(() => { api.get<{ trades: typeof trades }>('/api/refs').then((r) => setTrades(r.trades)); }, []);
  useEffect(() => {
    if (!h.client_id) return setAddresses([]);
    api.get<{ site_addresses: typeof addresses; kind: string; contacts: { full_name: string; is_primary: boolean }[] }>(`/api/clients/${h.client_id}`).then((c) => {
      setAddresses(c.site_addresses);
      setH((x) => ({ ...x, template: c.kind === 'particulier' ? 'particulier' : c.kind === 'collectivite' ? 'marche_public' : 'professionnel', contact_name: c.contacts.find((k) => k.is_primary)?.full_name ?? x.contact_name }));
    });
  }, [h.client_id]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try { const r = await api.post<{ id: string }>('/api/quotes', h); toast.ok('Devis créé.'); onCreated(r.id); } catch (err) { toast.err(errorText(err)); }
  };
  return (
    <Modal title="Nouveau devis" onClose={onClose}>
      <form className="form-grid" onSubmit={submit}>
        <Field label="Client *" wide><ClientSelect required value={h.client_id} onChange={(id) => setH({ ...h, client_id: id })} /></Field>
        <Field label="Objet des travaux *" wide><input required value={h.title} onChange={(e) => setH({ ...h, title: e.target.value })} placeholder="ex. Réfection de la cage d'escalier" /></Field>
        <Field label="Modèle"><select value={h.template} onChange={(e) => setH({ ...h, template: e.target.value })}>{Object.entries(TEMPLATES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Type de travaux"><select value={h.trade_code} onChange={(e) => setH({ ...h, trade_code: e.target.value })}><option value="">—</option>{trades.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
        <Field label="Interlocuteur"><input value={h.contact_name} onChange={(e) => setH({ ...h, contact_name: e.target.value })} /></Field>
        {addresses.length > 0 && <Field label="Adresse de chantier enregistrée" wide><select onChange={(e) => { const a = addresses.find((x) => x.id === e.target.value); if (a) setH({ ...h, site_label: a.label, site_line1: a.address_line1, site_line2: a.address_line2, site_postal: a.postal_code, site_city: a.city }); }}>
          <option value="">— Choisir ou saisir ci-dessous —</option>{addresses.map((a) => <option key={a.id} value={a.id}>{a.label || a.address_line1}, {a.city}</option>)}</select></Field>}
        <Field label="Adresse des travaux" wide><input value={h.site_line1} onChange={(e) => setH({ ...h, site_line1: e.target.value })} /></Field>
        <Field label="Code postal"><input value={h.site_postal} onChange={(e) => setH({ ...h, site_postal: e.target.value })} /></Field>
        <Field label="Ville"><input value={h.site_city} onChange={(e) => setH({ ...h, site_city: e.target.value })} /></Field>
        <div className="actions end" style={{ gridColumn: '1/-1' }}><button type="button" className="btn ghost" onClick={onClose}>Annuler</button><button className="btn primary">Créer le devis</button></div>
      </form>
    </Modal>
  );
}
