import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmtEur, fmtPct, qs } from '../api';
import { useSession } from '../session';
import { PageHeader, errorText, toast } from '../ui';
import ImportDialog from '../ImportDialog';

export const RELIABILITY: Record<string, [string, string]> = { verifie: ['Vérifié', 'green'], estimation: ['Estimation', 'orange'], a_valider: ['À valider', 'red'] };
export const ALERT_LABELS: Record<string, string> = { vente_a_perte: 'Vente à perte', marge_faible: 'Marge faible', sans_cout: 'Sans coût', composant_sans_prix: 'Prix manquant' };
interface Row { id: string; code: string; trade_code: string; trade_label: string; family: string; designation: string; unit_code: string; reliability: string;
  calc_debourse_sec?: string; calc_prix_vente: string; calc_taux_marque?: string | null; calc_alerts?: string[]; price_date: string | null }
interface Refs { trades: { code: string; label: string }[] }

export default function Prices() {
  const { can } = useSession();
  const cost = can('prices.cost.read');
  const nav = useNavigate();
  const [refs, setRefs] = useState<Refs | null>(null);
  const [f, setF] = useState({ q: '', trade: '', reliability: '', alert: '', archived: '0', sort: 'code', dir: 'asc', page: 1 });
  const [data, setData] = useState<{ total: number; rows: Row[] } | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const load = () => api.get<{ total: number; rows: Row[] }>(`/api/prices?${qs({ ...f, pageSize: 100 })}`).then((d) => { setData(d); setSel(new Set()); });
  useEffect(() => { api.get<Refs>('/api/refs').then(setRefs); }, []);
  useEffect(() => { const t = setTimeout(load, f.q ? 250 : 0); return () => clearTimeout(t); }, [f]);
  const pages = data ? Math.max(1, Math.ceil(data.total / 100)) : 1;
  const sortBy = (sort: string) => setF({ ...f, sort, dir: f.sort === sort && f.dir === 'asc' ? 'desc' : 'asc', page: 1 });
  const arrow = (s: string) => (f.sort === s ? (f.dir === 'asc' ? ' ▲' : ' ▼') : '');
  const toggle = (id: string) => { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s); };

  const bulk = async (action: string) => {
    let value: string | undefined;
    if (action === 'adjust_material_pct') { value = prompt('Variation des prix d\'achat des matériaux en % (ex. 5 pour +5 %, -3 pour −3 %) :') ?? undefined; if (!value) return; }
    if (action === 'set_margin') { value = prompt('Nouveau taux de marque en % (marge sur prix de vente) :') ?? undefined; if (!value) return; }
    if (action === 'set_reliability') { value = prompt('Fiabilité : verifie, estimation ou a_valider') ?? undefined; if (!value) return; }
    if (!confirm(`Appliquer à ${sel.size} ouvrage(s) ? Les prix sont recalculés et historisés. Les devis existants ne sont pas modifiés.`)) return;
    try { const r = await api.post<{ updated: number }>('/api/prices/bulk', { ids: [...sel], action, value }); toast.ok(`${r.updated} ouvrage(s) mis à jour.`); load(); }
    catch (e) { toast.err(errorText(e)); }
  };

  return (
    <>
      <PageHeader title="Bibliothèque de prix" sub={data ? `${data.total} ouvrage(s)` : ''} actions={<>
        <a className="btn ghost" href="/api/prices/modele-import.xlsx">Modèle d'import</a>
        {cost && <a className="btn" href="/api/prices/export.xlsx">Exporter Excel</a>}
        {can('prices.write') && cost && <button className="btn" onClick={() => setImporting(true)}>Importer</button>}
        {can('prices.write') && cost && <Link className="btn primary" to="/bibliotheque/nouveau">+ Nouvel ouvrage</Link>}
      </>} />
      <section className="card">
        <div className="filters">
          <input className="search" placeholder="Code, désignation, famille…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value, page: 1 })} autoFocus />
          <select value={f.trade} onChange={(e) => setF({ ...f, trade: e.target.value, page: 1 })}><option value="">Tous les corps d'état</option>{refs?.trades.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select>
          <select value={f.reliability} onChange={(e) => setF({ ...f, reliability: e.target.value, page: 1 })}><option value="">Toute fiabilité</option>{Object.entries(RELIABILITY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
          {cost && <select value={f.alert} onChange={(e) => setF({ ...f, alert: e.target.value, page: 1 })}><option value="">Toutes alertes</option>{Object.entries(ALERT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
          <label className="check"><input type="checkbox" checked={f.archived === '1'} onChange={(e) => setF({ ...f, archived: e.target.checked ? '1' : '0', page: 1 })} /> Archivés</label>
        </div>
        {sel.size > 0 && can('prices.write') && cost && <div className="bulkbar"><strong>{sel.size} sélectionné(s)</strong>
          <button className="btn small" onClick={() => bulk('adjust_material_pct')}>± % prix matériaux</button>
          <button className="btn small" onClick={() => bulk('set_margin')}>Fixer la marge</button>
          <button className="btn small" onClick={() => bulk('set_reliability')}>Fiabilité</button>
          <button className="btn small" onClick={() => bulk(f.archived === '1' ? 'unarchive' : 'archive')}>{f.archived === '1' ? 'Désarchiver' : 'Archiver'}</button></div>}
        <div className="table-wrap"><table className="table clickable"><thead><tr>
          {can('prices.write') && cost && <th><input type="checkbox" aria-label="Tout sélectionner" checked={!!data?.rows.length && sel.size === data.rows.length} onChange={(e) => setSel(e.target.checked ? new Set(data!.rows.map((r) => r.id)) : new Set())} /></th>}
          <th onClick={() => sortBy('code')}>Code{arrow('code')}</th><th onClick={() => sortBy('designation')}>Désignation{arrow('designation')}</th><th>U</th>
          {cost && <th className="num" onClick={() => sortBy('debourse')}>Déboursé{arrow('debourse')}</th>}
          <th className="num" onClick={() => sortBy('prix')}>Prix vente HT{arrow('prix')}</th>
          {cost && <th className="num" onClick={() => sortBy('marge')}>Marque{arrow('marge')}</th>}
          <th>Fiabilité</th>{cost && <th>Alertes</th>}</tr></thead><tbody>
          {data?.rows.map((r) => <tr key={r.id} onClick={() => nav(`/bibliotheque/${r.id}`)}>
            {can('prices.write') && cost && <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>}
            <td><code>{r.code}</code></td><td>{r.designation}<div className="muted small">{r.trade_label}{r.family ? ` · ${r.family}` : ''}</div></td><td>{r.unit_code}</td>
            {cost && <td className="num">{fmtEur(r.calc_debourse_sec)}</td>}<td className="num strong">{fmtEur(r.calc_prix_vente)}</td>
            {cost && <td className="num">{fmtPct(r.calc_taux_marque)}</td>}
            <td><span className={'badge ' + RELIABILITY[r.reliability][1]}>{RELIABILITY[r.reliability][0]}</span></td>
            {cost && <td>{r.calc_alerts?.map((a) => <span key={a} className={'badge ' + (a === 'vente_a_perte' ? 'red' : 'orange')}>{ALERT_LABELS[a]}</span>)}</td>}
          </tr>)}
          {data && data.rows.length === 0 && <tr><td colSpan={9} className="empty">Aucun ouvrage. Créez-en un ou importez votre bibliothèque depuis Excel (bouton « Modèle d'import »).</td></tr>}
        </tbody></table></div>
        {pages > 1 && <div className="pager"><button className="btn ghost small" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>‹ Précédent</button>
          <span>Page {f.page} / {pages}</span><button className="btn ghost small" disabled={f.page >= pages} onClick={() => setF({ ...f, page: f.page + 1 })}>Suivant ›</button></div>}
      </section>
      {importing && <ImportDialog url="/api/prices/import" label="Importer des ouvrages" onDone={load} onClose={() => setImporting(false)}
        help={<>Utilisez le « Modèle d'import » ou un export de la bibliothèque : onglet <strong>Ouvrages</strong> (une ligne par ouvrage) et onglet <strong>Composants</strong> (matériaux, main-d'œuvre, matériel… rattachés par le code). Un code existant est mis à jour ; ses composants ne sont remplacés que si l'onglet Composants est présent. Importez uniquement des prix dont vous disposez légalement.</>} />}
    </>
  );
}
