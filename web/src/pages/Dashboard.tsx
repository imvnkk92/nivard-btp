import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, fmtEur, fmtPct, qs } from '../api';
import { Kpi, useLoad } from '../ui';
import { QUOTE_STATUS, SITE_STATUS, TENDER_STATUS } from '../labels';

interface D {
  period: { from: string; to: string }; finance_visible: boolean;
  quotes?: { status: string; n: number; ht: string | null }[]; quotes_expiring?: { id: string; number: string; title: string; expires: string }[];
  sites?: { status: string; n: number }[]; late_sites?: { id: string; code: string; name: string; planned_end: string }[]; late_tasks?: { id: string; title: string; end_date: string; site_id: string; code: string }[]; open_reserves?: number;
  tender_deadlines?: { id: string; title: string; deadline: string; status: string }[]; new_notices?: number; reminders_due?: number;
  signed?: { ht: string; n: number }; invoiced?: { ht: string; vat: string; ttc: string }; cashed?: { ttc: string }; pending_quotes_ht?: string;
  unpaid?: { n: number; amount: string; overdue: string }; supplier_dues?: { id: string; supplier_ref: string; supplier: string; due_date: string; amount_ttc: string }[];
  retentions_to_recover?: { id: string; number: string; client: string; amount: string; release_from: string | null }[];
  monthly?: { month: string; invoiced_ht: string; cashed_ttc: string; signed_ht: string }[];
  site_finance?: { id: string; code: string; name: string; status: string; sale: string; budget_cost: string; real_cost: string; engaged: string; forecast_margin: string; projected_margin: string; progress: string; alerts: { level: string; message: string }[] }[];
}

export default function Dashboard() {
  const y = new Date().getFullYear();
  const [p, setP] = useState({ from: `${y}-01-01`, to: `${y}-12-31` });
  const [d] = useLoad(() => api.get<D>(`/api/dashboard?${qs(p)}`), [p.from, p.to]);
  if (!d) return <p className="muted">Chargement des indicateurs…</p>;
  const q = (s: string) => d.quotes?.find((x) => x.status === s);
  const quotesN = (d.quotes ?? []).reduce((a, x) => a + x.n, 0);
  const accepted = q('accepte')?.n ?? 0, refused = q('refuse')?.n ?? 0;
  const conv = accepted + refused ? (accepted / (accepted + refused)) * 100 : null;
  const max = Math.max(1, ...(d.monthly ?? []).flatMap((m) => [Number(m.invoiced_ht), Number(m.signed_ht), Number(m.cashed_ttc)]));
  return <>
    <div className="filters"><label className="check">Période du <input type="date" value={p.from} onChange={(e) => e.target.value && setP({ ...p, from: e.target.value })} /></label>
      <label className="check">au <input type="date" value={p.to} onChange={(e) => e.target.value && setP({ ...p, to: e.target.value })} /></label>
      {[y - 1, y].map((yy) => <button key={yy} className="btn ghost small" onClick={() => setP({ from: `${yy}-01-01`, to: `${yy}-12-31` })}>{yy}</button>)}</div>
    {d.finance_visible && <div className="kpis">
      <Kpi label="CA signé HT" value={fmtEur(d.signed?.ht)} sub={`${d.signed?.n ?? 0} devis / avenants acceptés`} />
      <Kpi label="CA facturé HT" value={fmtEur(d.invoiced?.ht)} sub={`TTC ${fmtEur(d.invoiced?.ttc)} (avoirs déduits)`} />
      <Kpi label="Encaissé TTC" value={fmtEur(d.cashed?.ttc)} sub="règlements reçus sur la période" />
      <Kpi label="Reste à encaisser TTC" value={fmtEur(d.unpaid?.amount)} tone={Number(d.unpaid?.overdue) > 0 ? 'warn' : undefined} sub={`dont en retard ${fmtEur(d.unpaid?.overdue)}`} />
      <Kpi label="Devis en attente HT" value={fmtEur(d.pending_quotes_ht)} sub={conv !== null ? `taux de transformation ${fmtPct(conv)}` : ''} />
    </div>}
    {!d.finance_visible && <div className="kpis">
      {d.quotes && <Kpi label="Devis sur la période" value={quotesN} sub={`${accepted} accepté(s)`} />}
      {d.sites && <Kpi label="Chantiers en cours" value={d.sites.find((s) => s.status === 'en_cours')?.n ?? 0} />}
      {d.open_reserves !== undefined && <Kpi label="Réserves ouvertes" value={d.open_reserves} />}
    </div>}

    {d.monthly && <section className="card"><h2>Mois par mois</h2>
      <div className="chart" role="img" aria-label="Graphique mensuel : signé, facturé, encaissé">{d.monthly.map((m) => <div key={m.month} className="chart-col" title={`${m.month} · signé ${fmtEur(m.signed_ht)} · facturé ${fmtEur(m.invoiced_ht)} HT · encaissé ${fmtEur(m.cashed_ttc)} TTC`}>
        <div className="bars"><i className="b1" style={{ height: `${(Number(m.signed_ht) / max) * 100}%` }} /><i className="b2" style={{ height: `${(Number(m.invoiced_ht) / max) * 100}%` }} /><i className="b3" style={{ height: `${(Number(m.cashed_ttc) / max) * 100}%` }} /></div>
        <span>{m.month.slice(5)}/{m.month.slice(2, 4)}</span></div>)}</div>
      <p className="legend"><i className="b1" /> signé HT <i className="b2" /> facturé HT <i className="b3" /> encaissé TTC</p></section>}

    <div className="grid2">
      {d.quotes && <section className="card"><h2>Devis</h2><table className="table compact"><tbody>{d.quotes.map((x) => <tr key={x.status}><td><Link to={`/devis?status=${x.status}`}>{QUOTE_STATUS[x.status]?.[0] ?? x.status}</Link></td><td className="num">{x.n}</td>{d.finance_visible && <td className="num">{fmtEur(x.ht)}</td>}</tr>)}
        {!d.quotes.length && <tr><td className="empty">Aucun devis sur la période.</td></tr>}</tbody></table>
        {!!d.quotes_expiring?.length && <><h3>Expirent sous 7 jours</h3><ul className="small">{d.quotes_expiring.map((x) => <li key={x.id}><Link to={`/devis/${x.id}`}>{x.number}</Link> {x.title} – {fmtDate(x.expires)}</li>)}</ul></>}</section>}
      {d.sites && <section className="card"><h2>Chantiers</h2><table className="table compact"><tbody>{d.sites.map((x) => <tr key={x.status}><td>{SITE_STATUS[x.status]?.[0]}</td><td className="num">{x.n}</td></tr>)}</tbody></table>
        {!!d.late_sites?.length && <><h3 className="text-err">En retard</h3><ul className="small">{d.late_sites.map((s) => <li key={s.id}><Link to={`/chantiers/${s.id}`}>{s.code}</Link> {s.name} (fin prévue {fmtDate(s.planned_end)})</li>)}</ul></>}
        {!!d.late_tasks?.length && <><h3>Tâches en retard</h3><ul className="small">{d.late_tasks.slice(0, 8).map((t) => <li key={t.id}><Link to={`/chantiers/${t.site_id}`}>{t.code}</Link> {t.title} ({fmtDate(t.end_date)})</li>)}</ul></>}
        {!!d.open_reserves && <p className="small">{d.open_reserves} réserve(s) ouverte(s).</p>}</section>}
    </div>

    {d.site_finance && d.site_finance.length > 0 && <section className="card"><h2>Rentabilité des chantiers actifs</h2><div className="table-wrap"><table className="table"><thead><tr><th>Chantier</th><th className="num">Vente HT</th><th className="num">Budget coûts</th><th className="num">Coûts réels</th><th className="num">Avanc.</th><th className="num">Marge prévue</th><th className="num">Marge projetée</th><th>Alertes</th></tr></thead><tbody>
      {d.site_finance.map((s) => <tr key={s.id}><td><Link to={`/chantiers/${s.id}`}>{s.code}</Link> {s.name}</td><td className="num">{fmtEur(s.sale)}</td><td className="num">{fmtEur(s.budget_cost)}</td><td className="num">{fmtEur(s.real_cost)}</td><td className="num">{fmtPct(s.progress)}</td>
        <td className="num">{fmtEur(s.forecast_margin)}</td><td className={'num ' + (Number(s.projected_margin) < Number(s.forecast_margin) * 0.9 ? 'text-err' : '')}>{fmtEur(s.projected_margin)}</td>
        <td>{s.alerts.slice(0, 2).map((a, i) => <div key={i} className={'mini ' + (a.level === 'err' ? 'text-err' : '')}>{a.message}</div>)}{s.alerts.length > 2 && <div className="mini">+{s.alerts.length - 2}</div>}</td></tr>)}</tbody></table></div></section>}

    <div className="grid2">
      {d.finance_visible && <section className="card"><h2>Trésorerie à venir</h2>
        <h3>Factures fournisseurs à payer (30 j)</h3><table className="table compact"><tbody>{d.supplier_dues?.map((x) => <tr key={x.id}><td>{fmtDate(x.due_date)}</td><td>{x.supplier}</td><td>{x.supplier_ref}</td><td className="num">{fmtEur(x.amount_ttc)}</td></tr>)}
          {!d.supplier_dues?.length && <tr><td className="empty">Rien à payer sous 30 jours.</td></tr>}</tbody></table>
        {!!d.retentions_to_recover?.length && <><h3>Retenues de garantie à récupérer</h3><table className="table compact"><tbody>{d.retentions_to_recover.map((r) => <tr key={r.id}><td><Link to={`/factures/${r.id}`}>{r.number}</Link></td><td>{r.client}</td><td>{r.release_from ? `à partir du ${fmtDate(r.release_from)}` : 'réception non saisie'}</td><td className="num">{fmtEur(r.amount)}</td></tr>)}</tbody></table></>}</section>}
      {d.tender_deadlines && <section className="card"><h2>Appels d'offres</h2>
        {d.new_notices !== undefined && <p><Link to="/appels-offres?tab=veille">{d.new_notices} nouvelle(s) annonce(s) de veille</Link></p>}
        <h3>Dates limites sous 15 jours</h3><table className="table compact"><tbody>{d.tender_deadlines.map((t) => <tr key={t.id}><td>{fmtDateTime(t.deadline)}</td><td><Link to={`/appels-offres/${t.id}`}>{t.title}</Link></td><td><span className={'badge ' + (TENDER_STATUS[t.status]?.[1] ?? 'grey')}>{TENDER_STATUS[t.status]?.[0]}</span></td></tr>)}
          {!d.tender_deadlines.length && <tr><td className="empty">Aucune échéance proche.</td></tr>}</tbody></table></section>}
    </div>
  </>;
}
