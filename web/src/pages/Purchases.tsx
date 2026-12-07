import { useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { api, fmtDate, fmtEur, fmtNum, fmtPct, qs } from '../api';
import { useSession } from '../session';
import { ActionButton, Badge, Field, Modal, PageHeader, Tabs, errorText, fieldErrors, toast, useLoad } from '../ui';
import { CATEGORIES, PO_STATUS, PRICE_STATUS, SINV_STATUS } from '../labels';

type Tab = 'commandes' | 'factures' | 'fournisseurs' | 'demandes' | 'prix';
interface Supplier { id: string; name: string; email: string; phone: string; contact_name: string; siret: string; address_line1: string; postal_code: string; city: string; website: string; payment_days: number; trades: string; notes: string; account_code: string; due?: string }
interface SiteOpt { id: string; code: string; name: string }
const PO_CATS = ['materiau', 'materiel', 'transport', 'evacuation', 'sous_traitance', 'frais'];
const useSuppliers = () => useLoad(() => api.get<Supplier[]>('/api/purchases/suppliers'), []);
const useSites = () => useLoad(() => api.get<{ rows: SiteOpt[] }>('/api/sites?pageSize=500').then((r) => r.rows), []);

export default function Purchases() {
  const { can } = useSession();
  const [sp] = useSearchParams();
  const [tab, setTab] = useState<Tab>((sp.get('tab') as Tab) || 'commandes');
  return <>
    <PageHeader title="Achats & fournisseurs" actions={<Link className="btn" to="/comparateur">Comparateur de prix</Link>} />
    <Tabs tabs={[['commandes', 'Commandes'], ['factures', 'Factures fournisseurs'], ['fournisseurs', 'Fournisseurs'], ['demandes', 'Demandes de prix'], ['prix', can('prices.cost.read') ? 'Prix & écarts' : 'Prix']]} value={tab} onChange={setTab} />
    {tab === 'commandes' && <Orders siteId={sp.get('site_id') ?? ''} />}
    {tab === 'factures' && <SupplierInvoices />}
    {tab === 'fournisseurs' && <Suppliers />}
    {tab === 'demandes' && <Requests />}
    {tab === 'prix' && <PriceHistory />}
  </>;
}

function Orders({ siteId }: { siteId: string }) {
  const { can } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ status: '', site_id: siteId, supplier_id: '' });
  const [rows] = useLoad(() => api.get<{ id: string; number: string | null; supplier_name: string; site_code: string | null; order_date: string; expected_date: string | null; total_ht: string; status: string; invoiced_ht: string }[]>(`/api/purchases/orders?${qs(f)}`), [f.status, f.site_id, f.supplier_id]);
  const [sups] = useSuppliers(); const [sites] = useSites();
  const [creating, setCreating] = useState(false);
  return <section className="card">
    <div className="filters">
      <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Tous les statuts</option>{Object.entries(PO_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      <select value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}><option value="">Tous les fournisseurs</option>{sups?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      <select value={f.site_id} onChange={(e) => setF({ ...f, site_id: e.target.value })}><option value="">Tous les chantiers</option>{sites?.map((s) => <option key={s.id} value={s.id}>{s.code} – {s.name}</option>)}</select>
      <span style={{ flex: 1 }} />{can('purchases.write') && <button className="btn primary" onClick={() => setCreating(true)}>+ Commande</button>}
    </div>
    <div className="table-wrap"><table className="table clickable"><thead><tr><th>N°</th><th>Fournisseur</th><th>Chantier</th><th>Date</th><th>Livraison prévue</th><th className="num">HT</th><th className="num">Facturé HT</th><th>Statut</th></tr></thead><tbody>
      {rows?.map((r) => <tr key={r.id} onClick={() => nav(`/achats/commandes/${r.id}`)}><td><code>{r.number ?? '—'}</code></td><td>{r.supplier_name}</td><td>{r.site_code ?? '—'}</td><td>{fmtDate(r.order_date)}</td><td>{fmtDate(r.expected_date)}</td>
        <td className="num">{fmtEur(r.total_ht)}</td><td className="num">{fmtEur(r.invoiced_ht)}</td><td><Badge map={PO_STATUS} value={r.status} /></td></tr>)}
      {rows && !rows.length && <tr><td colSpan={8} className="empty">Aucune commande.</td></tr>}</tbody></table></div>
    {creating && <OrderForm onClose={() => setCreating(false)} onSaved={(id) => nav(`/achats/commandes/${id}`)} defaultSite={f.site_id} />}
  </section>;
}

interface PoLine { designation: string; supplier_ref: string; unit_code: string | null; quantity: string; unit_price: string; vat_rate: string; planned_unit_cost?: string | null; received?: string; id?: string; amount_ht?: string }
interface Po { id: string; number: string | null; supplier_id: string; supplier_name: string; site_id: string | null; site_code: string | null; site_name: string | null; category: string; order_date: string; expected_date: string | null; delivery_address: string; notes: string;
  status: string; total_ht: string; total_vat: string; total_ttc: string; sent_at: string | null; lines: PoLine[]; deliveries: { id: string; received_on: string; supplier_ref: string; notes: string; file_id: string | null }[];
  invoices: { id: string; supplier_ref: string; invoice_date: string; amount_ht: string; status: string }[] }

function OrderForm({ po, onClose, onSaved, defaultSite }: { po?: Po; onClose: () => void; onSaved: (id: string) => void; defaultSite?: string }) {
  const [sups] = useSuppliers(); const [sites] = useSites();
  const [units] = useLoad(() => api.get<{ units: { code: string }[] }>('/api/refs').then((r) => r.units), []);
  const [b, setB] = useState({ supplier_id: po?.supplier_id ?? '', site_id: po?.site_id ?? defaultSite ?? '', category: po?.category ?? 'materiau', order_date: po?.order_date ?? new Date().toISOString().slice(0, 10),
    expected_date: po?.expected_date ?? '', delivery_address: po?.delivery_address ?? '', notes: po?.notes ?? '',
    lines: po?.lines.map((l) => ({ designation: l.designation, supplier_ref: l.supplier_ref, unit_code: l.unit_code, quantity: String(Number(l.quantity)), unit_price: String(Number(l.unit_price)), vat_rate: String(Number(l.vat_rate)), planned_unit_cost: l.planned_unit_cost ?? null }))
      ?? [{ designation: '', supplier_ref: '', unit_code: 'u', quantity: '1', unit_price: '', vat_rate: '20', planned_unit_cost: null }] as PoLine[] });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const setLine = (i: number, p: Partial<PoLine>) => setB({ ...b, lines: b.lines.map((l, j) => (j === i ? { ...l, ...p } : l)) });
  const total = b.lines.reduce((a, l) => a + Number(l.quantity || 0) * Number(l.unit_price || 0), 0);
  const save = async () => {
    setErrs({});
    try { const body = { ...b, site_id: b.site_id || null }; const r = po ? await api.put<{ id: string }>(`/api/purchases/orders/${po.id}`, body) : await api.post<{ id: string }>('/api/purchases/orders', body); toast.ok('Commande enregistrée (brouillon).'); onSaved(po?.id ?? r.id); }
    catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); }
  };
  return <Modal title={po ? `Modifier la commande ${po.number ?? ''}` : 'Nouvelle commande fournisseur'} onClose={onClose} wide>
    <div className="form-grid">
      <Field label="Fournisseur *" error={errs.supplier_id}><select value={b.supplier_id} onChange={(e) => setB({ ...b, supplier_id: e.target.value })}><option value="">— Choisir —</option>{sups?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <Field label="Chantier"><select value={b.site_id} onChange={(e) => setB({ ...b, site_id: e.target.value })}><option value="">— Stock / frais généraux —</option>{sites?.map((s) => <option key={s.id} value={s.id}>{s.code} – {s.name}</option>)}</select></Field>
      <Field label="Poste de coût"><select value={b.category} onChange={(e) => setB({ ...b, category: e.target.value })}>{PO_CATS.map((k) => <option key={k} value={k}>{CATEGORIES[k]}</option>)}</select></Field>
      <Field label="Date"><input type="date" value={b.order_date} onChange={(e) => setB({ ...b, order_date: e.target.value })} /></Field>
      <Field label="Livraison souhaitée"><input type="date" value={b.expected_date} onChange={(e) => setB({ ...b, expected_date: e.target.value })} /></Field>
      <Field label="Adresse de livraison" wide><input value={b.delivery_address} onChange={(e) => setB({ ...b, delivery_address: e.target.value })} /></Field>
    </div>
    <table className="table lines-table"><thead><tr><th>Désignation</th><th>Réf. fournisseur</th><th>U</th><th className="num">Qté</th><th className="num">PU HT</th><th className="num">TVA</th><th className="num">HT</th><th /></tr></thead><tbody>
      {b.lines.map((l, i) => <tr key={i}><td><input value={l.designation} onChange={(e) => setLine(i, { designation: e.target.value })} />{errs[`lines.${i}.designation`] && <span className="field-error">{errs[`lines.${i}.designation`]}</span>}</td>
        <td><input value={l.supplier_ref} onChange={(e) => setLine(i, { supplier_ref: e.target.value })} style={{ width: 110 }} /></td>
        <td><select value={l.unit_code ?? ''} onChange={(e) => setLine(i, { unit_code: e.target.value })}>{units?.map((u) => <option key={u.code}>{u.code}</option>)}</select></td>
        <td><input className="num-in" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
        <td><input className="num-in" inputMode="decimal" value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value })} /></td>
        <td><input className="num-in" style={{ width: 50 }} value={l.vat_rate} onChange={(e) => setLine(i, { vat_rate: e.target.value })} /></td>
        <td className="amount">{fmtEur(Number(l.quantity || 0) * Number(l.unit_price || 0))}</td>
        <td><button className="btn ghost small" onClick={() => setB({ ...b, lines: b.lines.filter((_, j) => j !== i) })}>✕</button></td></tr>)}</tbody></table>
    <div className="actions"><button className="btn small" onClick={() => setB({ ...b, lines: [...b.lines, { designation: '', supplier_ref: '', unit_code: 'u', quantity: '1', unit_price: '', vat_rate: '20' }] })}>+ Ligne</button><span style={{ flex: 1 }} /><strong>Total HT : {fmtEur(total)}</strong></div>
    <Field label="Notes"><textarea rows={2} value={b.notes} onChange={(e) => setB({ ...b, notes: e.target.value })} /></Field>
    <div className="actions end"><button className="btn ghost" onClick={onClose}>Annuler</button><button className="btn primary" onClick={save}>Enregistrer le brouillon</button></div>
  </Modal>;
}

export function PurchaseOrder() {
  const { id } = useParams();
  const { can } = useSession();
  const [po, reload] = useLoad(() => api.get<Po>(`/api/purchases/orders/${id}`), [id]);
  const [modal, setModal] = useState<null | 'edit' | 'send' | 'delivery' | 'invoice'>(null);
  if (!po) return <p className="muted">Chargement…</p>;
  return <>
    <PageHeader title={`Commande ${po.number ?? '(brouillon)'}`} sub={<>{po.supplier_name}{po.site_code && <> · <Link to={`/chantiers/${po.site_id}`}>{po.site_code} {po.site_name}</Link></>} · {CATEGORIES[po.category]}</>}
      actions={<><Link className="btn ghost" to="/achats">‹ Achats</Link><Badge map={PO_STATUS} value={po.status} /></>} />
    <div className="stick-actions">
      <a className="btn" href={`/api/purchases/orders/${po.id}/pdf`} target="_blank">Bon de commande PDF</a>
      {po.status === 'brouillon' && can('purchases.write') && <button className="btn" onClick={() => setModal('edit')}>Modifier</button>}
      {po.status === 'brouillon' && can('purchases.write') && <button className="btn primary" onClick={() => setModal('send')}>Valider et marquer envoyée…</button>}
      {['envoyee', 'partielle'].includes(po.status) && can('purchases.write') && <button className="btn primary" onClick={() => setModal('delivery')}>Réception / bon de livraison</button>}
      {po.status !== 'annulee' && po.status !== 'brouillon' && can('purchases.write') && <button className="btn" onClick={() => setModal('invoice')}>Saisir la facture fournisseur</button>}
      {['brouillon', 'envoyee'].includes(po.status) && !po.deliveries.length && can('purchases.write') && <ActionButton className="btn ghost" confirmText="Annuler cette commande ?" action={async () => { await api.post(`/api/purchases/orders/${po.id}/cancel`); reload(); }}>Annuler</ActionButton>}
    </div>
    {po.notes && <p className="alert warn">{po.notes}</p>}
    <section className="card"><table className="table"><thead><tr><th>Désignation</th><th>Réf.</th><th className="num">Qté</th><th className="num">Reçu</th><th className="num">PU HT</th>{can('prices.cost.read') && <th className="num">Prévu chiffrage</th>}<th className="num">HT</th></tr></thead><tbody>
      {po.lines.map((l) => <tr key={l.id}><td>{l.designation}</td><td>{l.supplier_ref}</td><td className="num">{fmtNum(l.quantity)} {l.unit_code}</td><td className="num">{fmtNum(l.received)}</td><td className="num">{fmtEur(l.unit_price)}</td>
        {can('prices.cost.read') && <td className="num">{l.planned_unit_cost ? <>{fmtEur(l.planned_unit_cost)}{Number(l.unit_price) > Number(l.planned_unit_cost) && <span className="badge red">+{fmtPct((Number(l.unit_price) / Number(l.planned_unit_cost) - 1) * 100)}</span>}</> : '—'}</td>}
        <td className="num">{fmtEur(l.amount_ht)}</td></tr>)}</tbody>
      <tfoot><tr><td colSpan={can('prices.cost.read') ? 6 : 5}>Total HT / TVA / TTC</td><td className="num">{fmtEur(po.total_ht)}<div className="mini">{fmtEur(po.total_vat)} · {fmtEur(po.total_ttc)}</div></td></tr></tfoot></table></section>
    <div className="split">
      <section className="card"><h2>Réceptions</h2><table className="table compact"><tbody>{po.deliveries.map((d) => <tr key={d.id}><td>{fmtDate(d.received_on)}</td><td>BL {d.supplier_ref || '—'}</td><td>{d.notes}</td>
        <td><a className="btn ghost small" href={`/api/docs/deliveries/${d.id}.pdf`} target="_blank">PDF</a>{d.file_id && <a className="btn ghost small" href={`/api/purchases/files/${d.file_id}`} target="_blank">Scan</a>}
          {can('purchases.write') && <label className="btn ghost small">Joindre<input hidden type="file" accept="image/*,application/pdf" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const fd = new FormData(); fd.append('file', f); try { await api.post(`/api/purchases/deliveries/${d.id}/file`, fd); reload(); } catch (x) { toast.err(errorText(x)); } }} /></label>}</td></tr>)}
        {!po.deliveries.length && <tr><td className="empty">Aucune réception.</td></tr>}</tbody></table></section>
      <section className="card"><h2>Factures fournisseur</h2><table className="table compact"><tbody>{po.invoices.map((i) => <tr key={i.id}><td>{i.supplier_ref}</td><td>{fmtDate(i.invoice_date)}</td><td className="num">{fmtEur(i.amount_ht)} HT</td><td><Badge map={SINV_STATUS} value={i.status} /></td></tr>)}
        {!po.invoices.length && <tr><td className="empty">Aucune facture rapprochée.</td></tr>}</tbody></table></section>
    </div>
    {modal === 'edit' && <OrderForm po={po} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
    {modal === 'send' && <Modal title="Envoi de la commande" onClose={() => setModal(null)}>
      <p>Vous confirmez avoir vérifié les quantités et les prix, et <strong>transmettre vous-même</strong> cette commande à {po.supplier_name} (PDF à envoyer par e-mail ou à remettre).</p>
      <p className="muted small">L'application n'envoie rien automatiquement : ce bouton enregistre la validation et l'engagement de dépense.</p>
      <div className="actions end"><button className="btn ghost" onClick={() => setModal(null)}>Annuler</button><ActionButton className="btn primary" action={async () => { await api.post(`/api/purchases/orders/${po.id}/send`, { confirm: true }); setModal(null); reload(); }} ok="Commande validée et marquée envoyée.">Je confirme l'envoi</ActionButton></div></Modal>}
    {modal === 'delivery' && <DeliveryForm po={po} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    {modal === 'invoice' && <SupplierInvoiceForm po={po} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
  </>;
}

function DeliveryForm({ po, onClose, onDone }: { po: Po; onClose: () => void; onDone: () => void }) {
  const [b, setB] = useState({ received_on: new Date().toISOString().slice(0, 10), supplier_ref: '', notes: '' });
  const [q, setQ] = useState<Record<string, string>>(() => Object.fromEntries(po.lines.map((l) => [l.id!, String(Math.max(0, Number(l.quantity) - Number(l.received ?? 0)))])));
  return <Modal title="Réception de marchandises" onClose={onClose} wide>
    <div className="form-grid"><Field label="Date de réception"><input type="date" value={b.received_on} onChange={(e) => setB({ ...b, received_on: e.target.value })} /></Field>
      <Field label="N° de bon de livraison"><input value={b.supplier_ref} onChange={(e) => setB({ ...b, supplier_ref: e.target.value })} /></Field>
      <Field label="Remarques (manquants, casse…)" wide><input value={b.notes} onChange={(e) => setB({ ...b, notes: e.target.value })} /></Field></div>
    <table className="table"><thead><tr><th>Désignation</th><th className="num">Commandé</th><th className="num">Déjà reçu</th><th className="num">Reçu ce jour</th></tr></thead><tbody>
      {po.lines.map((l) => <tr key={l.id}><td>{l.designation}</td><td className="num">{fmtNum(l.quantity)}</td><td className="num">{fmtNum(l.received)}</td><td className="num"><input className="num-in" inputMode="decimal" value={q[l.id!]} onChange={(e) => setQ({ ...q, [l.id!]: e.target.value })} /></td></tr>)}</tbody></table>
    <div className="actions end"><ActionButton className="btn primary" action={async () => { await api.post(`/api/purchases/orders/${po.id}/deliveries`, { ...b, lines: Object.entries(q).filter(([, v]) => Number(v) > 0).map(([po_line_id, quantity]) => ({ po_line_id, quantity })) }); onDone(); }} ok="Réception enregistrée.">Enregistrer la réception</ActionButton></div>
  </Modal>;
}

function SupplierInvoiceForm({ po, onClose, onDone }: { po?: Po; onClose: () => void; onDone: () => void }) {
  const [sups] = useSuppliers(); const [sites] = useSites();
  const [b, setB] = useState({ supplier_id: po?.supplier_id ?? '', supplier_ref: '', site_id: po?.site_id ?? '', purchase_order_id: po?.id ?? null, category: po?.category ?? 'materiau', invoice_date: new Date().toISOString().slice(0, 10), due_date: '', amount_ht: po ? String(Number(po.total_ht)) : '', amount_vat: po ? String(Number(po.total_vat)) : '', notes: '' });
  const [file, setFile] = useState<File | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const save = async () => {
    setErrs({});
    try {
      const r = await api.post<{ id: string; warning?: string }>('/api/purchases/invoices', { ...b, site_id: b.site_id || null });
      if (file) { const fd = new FormData(); fd.append('file', file); await api.post(`/api/purchases/invoices/${r.id}/file`, fd); }
      if (r.warning) toast.err(r.warning); else toast.ok('Facture fournisseur enregistrée.');
      onDone();
    } catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); }
  };
  return <Modal title="Facture fournisseur" onClose={onClose}>
    <div className="form-grid">
      <Field label="Fournisseur *" error={errs.supplier_id}><select disabled={!!po} value={b.supplier_id} onChange={(e) => setB({ ...b, supplier_id: e.target.value })}><option value="">— Choisir —</option>{sups?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <Field label="N° facture fournisseur *" error={errs.supplier_ref}><input value={b.supplier_ref} onChange={(e) => setB({ ...b, supplier_ref: e.target.value })} /></Field>
      {!po && <Field label="Chantier"><select value={b.site_id} onChange={(e) => setB({ ...b, site_id: e.target.value })}><option value="">— Frais généraux —</option>{sites?.map((s) => <option key={s.id} value={s.id}>{s.code} – {s.name}</option>)}</select></Field>}
      {!po && <Field label="Poste"><select value={b.category} onChange={(e) => setB({ ...b, category: e.target.value })}>{PO_CATS.map((k) => <option key={k} value={k}>{CATEGORIES[k]}</option>)}</select></Field>}
      <Field label="Date facture"><input type="date" value={b.invoice_date} onChange={(e) => setB({ ...b, invoice_date: e.target.value })} /></Field>
      <Field label="Échéance" hint="Vide = délai du fournisseur"><input type="date" value={b.due_date} onChange={(e) => setB({ ...b, due_date: e.target.value })} /></Field>
      <Field label="Montant HT *" error={errs.amount_ht}><input inputMode="decimal" value={b.amount_ht} onChange={(e) => setB({ ...b, amount_ht: e.target.value })} /></Field>
      <Field label="TVA"><input inputMode="decimal" value={b.amount_vat} onChange={(e) => setB({ ...b, amount_vat: e.target.value })} /></Field>
      <Field label="Scan (PDF/image)" wide><input type="file" accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
    </div>
    <div className="actions end"><button className="btn primary" onClick={save}>Enregistrer</button></div>
  </Modal>;
}

function SupplierInvoices() {
  const { can } = useSession();
  const [status, setStatus] = useState('a_payer');
  const [rows, reload] = useLoad(() => api.get<{ id: string; supplier_name: string; supplier_ref: string; site_code: string | null; po_number: string | null; invoice_date: string; due_date: string; amount_ht: string; amount_ttc: string; status: string; overdue: boolean; file_id: string | null; category: string }[]>(`/api/purchases/invoices?${qs({ status })}`), [status]);
  const [creating, setCreating] = useState(false);
  const total = (rows ?? []).reduce((a, r) => a + Number(r.amount_ttc), 0);
  return <section className="card">
    <div className="filters"><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Toutes</option>{Object.entries(SINV_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      <span className="muted">Total TTC : {fmtEur(total)}</span><span style={{ flex: 1 }} />{can('purchases.write') && <button className="btn primary" onClick={() => setCreating(true)}>+ Facture fournisseur</button>}</div>
    <div className="table-wrap"><table className="table"><thead><tr><th>Fournisseur</th><th>N°</th><th>Chantier</th><th>Commande</th><th>Date</th><th>Échéance</th><th className="num">HT</th><th className="num">TTC</th><th>Statut</th><th /></tr></thead><tbody>
      {rows?.map((r) => <tr key={r.id} className={r.overdue ? 'over' : ''}><td>{r.supplier_name}</td><td>{r.supplier_ref}{r.file_id && <a className="mini" href={`/api/purchases/files/${r.file_id}`} target="_blank"> 📎</a>}</td><td>{r.site_code ?? <span className="muted">FG</span>}</td><td>{r.po_number ?? '—'}</td>
        <td>{fmtDate(r.invoice_date)}</td><td>{fmtDate(r.due_date)}{r.overdue && <span className="badge red">échue</span>}</td><td className="num">{fmtEur(r.amount_ht)}</td><td className="num">{fmtEur(r.amount_ttc)}</td><td><Badge map={SINV_STATUS} value={r.status} /></td>
        <td>{can('purchases.write') && r.status === 'a_payer' && <ActionButton className="btn small" action={async () => { await api.patch(`/api/purchases/invoices/${r.id}`, { status: 'payee', paid_on: new Date().toISOString().slice(0, 10) }); reload(); }} ok="Marquée payée.">Payée</ActionButton>}</td></tr>)}
      {rows && !rows.length && <tr><td colSpan={10} className="empty">Aucune facture.</td></tr>}</tbody></table></div>
    {creating && <SupplierInvoiceForm onClose={() => setCreating(false)} onDone={() => { setCreating(false); reload(); }} />}
  </section>;
}

function Suppliers() {
  const { can } = useSession();
  const [rows, reload] = useSuppliers();
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Partial<Supplier> | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const list = rows?.filter((s) => !q || (s.name + s.trades).toLowerCase().includes(q.toLowerCase()));
  const t = (k: keyof Supplier) => ({ value: (edit?.[k] as string) ?? '', onChange: (e: { target: { value: string } }) => setEdit({ ...edit, [k]: e.target.value }) });
  return <section className="card">
    <div className="filters"><input className="search" placeholder="Nom, spécialité…" value={q} onChange={(e) => setQ(e.target.value)} /><span style={{ flex: 1 }} />{can('purchases.write') && <button className="btn primary" onClick={() => setEdit({ payment_days: 30 })}>+ Fournisseur</button>}</div>
    <div className="table-wrap"><table className="table clickable"><thead><tr><th>Nom</th><th>Spécialités</th><th>Contact</th><th>Téléphone</th><th className="num">Délai paiement</th><th className="num">À payer TTC</th></tr></thead><tbody>
      {list?.map((s) => <tr key={s.id} onClick={() => can('purchases.write') && setEdit(s)}><td>{s.name}</td><td>{s.trades}</td><td>{s.contact_name}<div className="mini">{s.email}</div></td><td>{s.phone}</td><td className="num">{s.payment_days} j</td><td className="num">{fmtEur(s.due)}</td></tr>)}
      {list && !list.length && <tr><td colSpan={6} className="empty">Aucun fournisseur.</td></tr>}</tbody></table></div>
    {edit && <Modal title={edit.id ? edit.name! : 'Nouveau fournisseur'} onClose={() => setEdit(null)} wide><div className="form-grid">
      <Field label="Nom *" error={errs.name}><input {...t('name')} /></Field><Field label="Spécialités"><input {...t('trades')} placeholder="ex. sanitaire, chauffage" /></Field>
      <Field label="Contact"><input {...t('contact_name')} /></Field><Field label="E-mail" error={errs.email}><input {...t('email')} /></Field><Field label="Téléphone"><input {...t('phone')} /></Field>
      <Field label="SIRET" error={errs.siret}><input {...t('siret')} /></Field><Field label="Adresse" wide><input {...t('address_line1')} /></Field>
      <Field label="Code postal"><input {...t('postal_code')} /></Field><Field label="Ville"><input {...t('city')} /></Field><Field label="Site web"><input {...t('website')} /></Field>
      <Field label="Délai de paiement (jours)"><input type="number" value={edit.payment_days ?? 30} onChange={(e) => setEdit({ ...edit, payment_days: Number(e.target.value) })} /></Field>
      <Field label="Compte comptable"><input {...t('account_code')} placeholder="ex. 401XXXX" /></Field><Field label="Notes" wide><textarea rows={2} {...t('notes')} /></Field></div>
      <div className="actions end"><button className="btn primary" onClick={async () => { setErrs({}); try { if (edit.id) await api.put(`/api/purchases/suppliers/${edit.id}`, edit); else await api.post('/api/purchases/suppliers', edit); setEdit(null); reload(); toast.ok('Fournisseur enregistré.'); } catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); } }}>Enregistrer</button></div></Modal>}
  </section>;
}

interface Rfq { id: string; title: string; site_id: string | null; site_code?: string; needed_by: string | null; lines: { designation: string; unit_code: string | null; quantity: string }[]; status?: string; replies: number | ({ id: string; supplier_name: string; line_prices: (string | null)[]; delivery_fee: string; lead_time_days: number | null; valid_until: string | null; total_ht: string; complete: boolean; expired: boolean; notes: string }[]); best_reply_id?: string | null; created_at: string }
function Requests() {
  const { can } = useSession();
  const nav = useNavigate();
  const [rows, reload] = useLoad(() => api.get<Rfq[]>('/api/purchases/requests'), []);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [sites] = useSites(); const [sups] = useSuppliers();
  const [nb, setNb] = useState({ title: '', site_id: '', needed_by: '', lines: [{ designation: '', unit_code: 'u', quantity: '1' }] });
  const [detail, reloadDetail] = useLoad(() => (open ? api.get<Rfq>(`/api/purchases/requests/${open}`) : Promise.resolve(null)), [open]);
  const [reply, setReply] = useState<{ supplier_id: string; line_prices: string[]; delivery_fee: string; lead_time_days: string; valid_until: string; notes: string } | null>(null);
  return <section className="card">
    <p className="muted small">Consultez plusieurs fournisseurs sur une même liste, saisissez leurs réponses, puis comparez. Un fournisseur qui n'a pas chiffré toutes les lignes est signalé « incomplet ».</p>
    <div className="actions">{can('purchases.write') && <button className="btn primary" onClick={() => setCreating(true)}>+ Demande de prix</button>}</div>
    <table className="table clickable"><thead><tr><th>Objet</th><th>Chantier</th><th>Pour le</th><th className="num">Lignes</th><th className="num">Réponses</th></tr></thead><tbody>
      {rows?.map((r) => <tr key={r.id} onClick={() => setOpen(r.id)}><td>{r.title}</td><td>{r.site_code ?? '—'}</td><td>{fmtDate(r.needed_by)}</td><td className="num">{r.lines.length}</td><td className="num">{String(r.replies)}</td></tr>)}
      {rows && !rows.length && <tr><td colSpan={5} className="empty">Aucune demande.</td></tr>}</tbody></table>
    {creating && <Modal title="Nouvelle demande de prix" onClose={() => setCreating(false)} wide>
      <div className="form-grid"><Field label="Objet *" wide><input value={nb.title} onChange={(e) => setNb({ ...nb, title: e.target.value })} /></Field>
        <Field label="Chantier"><select value={nb.site_id} onChange={(e) => setNb({ ...nb, site_id: e.target.value })}><option value="">—</option>{sites?.map((s) => <option key={s.id} value={s.id}>{s.code} – {s.name}</option>)}</select></Field>
        <Field label="Pour le"><input type="date" value={nb.needed_by} onChange={(e) => setNb({ ...nb, needed_by: e.target.value })} /></Field></div>
      <table className="table lines-table"><tbody>{nb.lines.map((l, i) => <tr key={i}><td><input placeholder="Désignation" value={l.designation} onChange={(e) => setNb({ ...nb, lines: nb.lines.map((x, j) => (j === i ? { ...x, designation: e.target.value } : x)) })} /></td>
        <td><input style={{ width: 60 }} value={l.unit_code} onChange={(e) => setNb({ ...nb, lines: nb.lines.map((x, j) => (j === i ? { ...x, unit_code: e.target.value } : x)) })} /></td>
        <td><input className="num-in" value={l.quantity} onChange={(e) => setNb({ ...nb, lines: nb.lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)) })} /></td></tr>)}</tbody></table>
      <div className="actions"><button className="btn small" onClick={() => setNb({ ...nb, lines: [...nb.lines, { designation: '', unit_code: 'u', quantity: '1' }] })}>+ Ligne</button></div>
      <div className="actions end"><ActionButton className="btn primary" action={async () => { await api.post('/api/purchases/requests', { ...nb, site_id: nb.site_id || null, lines: nb.lines.filter((l) => l.designation) }); setCreating(false); reload(); }} ok="Demande créée.">Créer</ActionButton></div></Modal>}
    {open && detail && Array.isArray(detail.replies) && <Modal title={detail.title} onClose={() => setOpen(null)} wide>
      <div className="table-wrap"><table className="table"><thead><tr><th>Désignation</th><th className="num">Qté</th>{detail.replies.map((x) => <th key={x.id} className="num">{x.supplier_name}{x.id === detail.best_reply_id && <span className="badge green">moins cher</span>}{!x.complete && <span className="badge orange">incomplet</span>}{x.expired && <span className="badge red">expiré</span>}</th>)}</tr></thead><tbody>
        {detail.lines.map((l, i) => <tr key={i}><td>{l.designation}</td><td className="num">{fmtNum(l.quantity)} {l.unit_code}</td>{(detail.replies as Exclude<Rfq['replies'], number>).map((x) => <td key={x.id} className="num">{x.line_prices[i] != null && x.line_prices[i] !== '' ? fmtEur(x.line_prices[i]) : '—'}</td>)}</tr>)}
        <tr><td>Livraison</td><td />{detail.replies.map((x) => <td key={x.id} className="num">{fmtEur(x.delivery_fee)}</td>)}</tr>
        <tr className="sub"><td><strong>Total HT</strong></td><td />{detail.replies.map((x) => <td key={x.id} className="num"><strong>{fmtEur(x.total_ht)}</strong><div className="mini">{x.lead_time_days != null ? `${x.lead_time_days} j` : ''}</div>
          {can('purchases.write') && <ActionButton className="btn small" confirmText={`Attribuer à ${x.supplier_name} ? Une commande sera préparée en brouillon (rien n'est envoyé).`} action={async () => { const r = await api.post<{ po_id: string }>(`/api/purchases/requests/${detail.id}/award`, { reply_id: x.id }); nav(`/achats/commandes/${r.po_id}`); }}>Attribuer</ActionButton>}</td>)}</tr>
      </tbody></table></div>
      {can('purchases.write') && !reply && <button className="btn" onClick={() => setReply({ supplier_id: '', line_prices: detail.lines.map(() => ''), delivery_fee: '0', lead_time_days: '', valid_until: '', notes: '' })}>+ Saisir une réponse fournisseur</button>}
      {reply && <div className="card inner"><div className="form-grid">
        <Field label="Fournisseur"><select value={reply.supplier_id} onChange={(e) => setReply({ ...reply, supplier_id: e.target.value })}><option value="">—</option>{sups?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        {detail.lines.map((l, i) => <Field key={i} label={`PU HT : ${l.designation}`}><input inputMode="decimal" placeholder="non chiffré" value={reply.line_prices[i]} onChange={(e) => setReply({ ...reply, line_prices: reply.line_prices.map((p, j) => (j === i ? e.target.value : p)) })} /></Field>)}
        <Field label="Frais de livraison HT"><input value={reply.delivery_fee} onChange={(e) => setReply({ ...reply, delivery_fee: e.target.value })} /></Field>
        <Field label="Délai (jours)"><input value={reply.lead_time_days} onChange={(e) => setReply({ ...reply, lead_time_days: e.target.value })} /></Field>
        <Field label="Valable jusqu'au"><input type="date" value={reply.valid_until} onChange={(e) => setReply({ ...reply, valid_until: e.target.value })} /></Field></div>
        <div className="actions end"><button className="btn ghost" onClick={() => setReply(null)}>Annuler</button><ActionButton className="btn primary" action={async () => {
          await api.post(`/api/purchases/requests/${detail.id}/replies`, { ...reply, line_prices: reply.line_prices.map((p) => (p === '' ? null : p)), lead_time_days: reply.lead_time_days === '' ? null : reply.lead_time_days }); setReply(null); reloadDetail(); reload(); }} ok="Réponse enregistrée.">Enregistrer</ActionButton></div></div>}
    </Modal>}
  </section>;
}

function PriceHistory() {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [rows] = useLoad(() => api.get<{ id: string; supplier_name: string; supplier_ref: string; designation: string; unit_code: string | null; unit_price: string; previous_price: string | null; price_date: string; price_status: string; source: string }[]>(`/api/purchases/prices?${qs({ q })}`), [q]);
  const [vars] = useLoad(() => (can('prices.cost.read') ? api.get<{ number: string; order_date: string; supplier_name: string; site_code: string | null; designation: string; quantity: string; unit_price: string; planned_unit_cost: string; variance_pct: string; variance_amount: string }[]>('/api/purchases/variances') : Promise.resolve([])), []);
  return <>
    {can('prices.cost.read') && <section className="card"><h2>Écarts prix prévu / prix acheté</h2><div className="table-wrap report-list"><table className="table"><thead><tr><th>Commande</th><th>Fournisseur</th><th>Chantier</th><th>Article</th><th className="num">Prévu</th><th className="num">Acheté</th><th className="num">Écart</th></tr></thead><tbody>
      {vars?.map((v, i) => <tr key={i}><td>{v.number}</td><td>{v.supplier_name}</td><td>{v.site_code ?? '—'}</td><td>{v.designation}</td><td className="num">{fmtEur(v.planned_unit_cost)}</td><td className="num">{fmtEur(v.unit_price)}</td>
        <td className={'num ' + (Number(v.variance_pct) > 0 ? 'text-err' : 'text-ok')}>{Number(v.variance_pct) > 0 ? '+' : ''}{fmtPct(v.variance_pct)} ({fmtEur(v.variance_amount)})</td></tr>)}
      {vars && !vars.length && <tr><td colSpan={7} className="empty">Aucun écart (les écarts apparaissent quand une référence commandée existe dans un chiffrage).</td></tr>}</tbody></table></div></section>}
    <section className="card"><h2>Historique des prix fournisseurs</h2><div className="filters"><input className="search" placeholder="Désignation, référence, marque, EAN…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="table-wrap report-list"><table className="table"><thead><tr><th>Date</th><th>Fournisseur</th><th>Réf.</th><th>Désignation</th><th className="num">Prix HT</th><th className="num">Précédent</th><th>Statut</th></tr></thead><tbody>
        {rows?.map((r) => { const up = r.previous_price && Number(r.unit_price) > Number(r.previous_price); return <tr key={r.id}><td>{fmtDate(r.price_date)}</td><td>{r.supplier_name}</td><td>{r.supplier_ref}</td><td>{r.designation}</td>
          <td className="num">{fmtEur(r.unit_price)}{r.unit_code && <span className="mini"> /{r.unit_code}</span>}</td><td className="num">{r.previous_price ? <>{fmtEur(r.previous_price)}{up && <span className="badge red">hausse {fmtPct((Number(r.unit_price) / Number(r.previous_price) - 1) * 100)}</span>}</> : '—'}</td>
          <td><Badge map={PRICE_STATUS} value={r.price_status} /></td></tr>; })}
        {rows && !rows.length && <tr><td colSpan={7} className="empty">Aucun prix enregistré.</td></tr>}</tbody></table></div></section>
  </>;
}
