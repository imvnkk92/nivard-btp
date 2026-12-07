import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, fmtEur, qs } from '../api';
import { useSession } from '../session';
import ClientSelect from '../ClientSelect';
import { ActionButton, Badge, Field, Modal, PageHeader, errorText, fieldErrors, toast, useLoad } from '../ui';
import { INVOICE_TYPE, PAY_METHOD } from '../labels';
import { computeInvoiceTotals, lineNumbers, type DocLine } from '../../../shared/quote';

interface Row { id: string; number: string | null; type: string; status: string; title: string; issue_date: string; due_date: string; total_ht: string; total_ttc: string; net_to_pay: string; client_name: string; site_code: string | null; balance: string; overdue: boolean; reminder_level: number | null }
const PAY_STATE = (r: { status: string; type: string; balance: string; overdue: boolean }): [string, string] => r.status === 'brouillon' ? ['Brouillon', 'grey'] : r.type === 'avoir' ? ['Avoir émis', 'blue']
  : Number(r.balance) <= 0.005 ? ['Payée', 'green'] : r.overdue ? ['En retard', 'red'] : ['À encaisser', 'orange'];

export default function Invoices() {
  const { can } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ q: '', type: '', status: '', from: '', to: '' });
  const [data] = useLoad(() => api.get<{ total: number; total_ht: string; total_due: string; rows: Row[] }>(`/api/invoices?${qs({ ...f, pageSize: 300 })}`), [f.q, f.type, f.status, f.from, f.to]);
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  return <>
    <PageHeader title="Factures" sub={data ? `${data.total} document(s) · ${fmtEur(data.total_ht)} HT · reste à encaisser ${fmtEur(data.total_due)}` : ''}
      actions={<>{can('invoices.validate') && <button className="btn" onClick={() => setExporting(true)}>Export comptable</button>}{can('invoices.write') && <button className="btn primary" onClick={() => setCreating(true)}>+ Facture libre</button>}</>} />
    <section className="card">
      <div className="filters">
        <input className="search" placeholder="N°, objet, client…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="">Tous les types</option>{Object.entries(INVOICE_TYPE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Tous</option><option value="brouillon">Brouillons</option><option value="emise">Émises</option><option value="impayee">À encaisser</option><option value="en_retard">En retard</option><option value="payee">Payées</option></select>
        <label className="check">Du <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label><label className="check">au <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
      </div>
      <div className="table-wrap"><table className="table clickable"><thead><tr><th>N°</th><th>Type</th><th>Client / objet</th><th>Date</th><th>Échéance</th><th className="num">TTC</th><th className="num">Reste dû</th><th>État</th></tr></thead><tbody>
        {data?.rows.map((r) => <tr key={r.id} onClick={() => nav(`/factures/${r.id}`)}><td><code>{r.number ?? 'brouillon'}</code></td><td>{INVOICE_TYPE[r.type]}</td><td>{r.client_name}<div className="mini">{r.title}{r.site_code ? ` · ${r.site_code}` : ''}</div></td>
          <td>{fmtDate(r.issue_date)}</td><td>{fmtDate(r.due_date)}</td><td className="num">{r.type === 'avoir' ? '−' : ''}{fmtEur(r.total_ttc)}</td><td className="num">{r.type === 'avoir' || r.status === 'brouillon' ? '—' : fmtEur(r.balance)}</td>
          <td><span className={'badge ' + PAY_STATE(r)[1]}>{PAY_STATE(r)[0]}</span>{r.reminder_level && <span className="badge orange">relance {r.reminder_level}</span>}</td></tr>)}
        {data && !data.rows.length && <tr><td colSpan={8} className="empty">Aucune facture. Les factures d'acompte, de situation et finales se créent depuis le devis ou le chantier.</td></tr>}
      </tbody></table></div>
    </section>
    {creating && <NewInvoice onClose={() => setCreating(false)} onCreated={(id) => nav(`/factures/${id}`)} />}
    {exporting && <AccountingExport onClose={() => setExporting(false)} />}
  </>;
}

function NewInvoice({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [b, setB] = useState({ client_id: '', title: '' });
  return <Modal title="Facture libre (sans devis)" onClose={onClose}><div className="form-grid">
    <Field label="Client *" wide><ClientSelect value={b.client_id} onChange={(id) => setB({ ...b, client_id: id })} /></Field>
    <Field label="Objet" wide><input value={b.title} onChange={(e) => setB({ ...b, title: e.target.value })} /></Field></div>
    <p className="muted small">Pour facturer un devis accepté, utilisez plutôt les boutons « Facture d'acompte » / « Facture finale » du devis, ou les situations du chantier.</p>
    <div className="actions end"><ActionButton className="btn primary" disabled={!b.client_id} action={async () => { const r = await api.post<{ id: string }>('/api/invoices', b); onCreated(r.id); }}>Créer le brouillon</ActionButton></div></Modal>;
}

function AccountingExport({ onClose }: { onClose: () => void }) {
  const y = new Date().getFullYear();
  const [b, setB] = useState({ from: `${y}-01-01`, to: new Date().toISOString().slice(0, 10), journal: 'tous' });
  return <Modal title="Export comptable" onClose={onClose}><div className="form-grid">
    <Field label="Du"><input type="date" value={b.from} onChange={(e) => setB({ ...b, from: e.target.value })} /></Field><Field label="Au"><input type="date" value={b.to} onChange={(e) => setB({ ...b, to: e.target.value })} /></Field>
    <Field label="Journal"><select value={b.journal} onChange={(e) => setB({ ...b, journal: e.target.value })}><option value="tous">Tous</option><option value="VT">Ventes</option><option value="HA">Achats</option><option value="BQ">Banque (encaissements)</option></select></Field></div>
    <p className="muted small">Fichier CSV (séparateur « ; ») avec les colonnes du FEC. Les comptes se règlent dans Paramètres › Comptabilité. À faire contrôler par votre expert-comptable avant import.</p>
    <div className="actions end"><a className="btn primary" href={`/api/accounting/export.csv?${qs(b)}`} onClick={() => setTimeout(onClose, 300)}>Télécharger</a></div></Modal>;
}

interface ILine extends DocLine { id?: string; unit_code: string | null; is_deduction?: boolean; quote_line_id?: string | null; description: string; _k?: number }
interface Inv { id: string; number: string | null; type: string; status: string; title: string; issue_date: string; due_date: string; payment_terms: string; notes: string; discount_pct: string; retention_pct: string;
  total_ht: string; total_vat: string; total_ttc: string; retention_amount: string; net_to_pay: string; client_id: string; client_name: string; site_id: string | null; site_code: string | null; site_name: string | null;
  quote_id: string | null; quote_number: string | null; credited_invoice_id: string | null; credited_number: string | null; balance: string | null; paid: string | null; credited: string | null; retention_paid: string | null; validated_at: string | null;
  lines: ILine[]; payments: { id: string; paid_on: string; amount: string; method: string; reference: string; user_name: string | null }[]; reminders: { id: string; level: number; sent_on: string; channel: string; note: string; user_name: string | null }[];
  credits: { id: string; number: string | null; status: string; total_ttc: string; issue_date: string }[]; statement: { id: string; rank: number; number: string } | null }

export function InvoiceDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useSession();
  const [inv, reload] = useLoad(() => api.get<Inv>(`/api/invoices/${id}`), [id]);
  const [d, setD] = useState<Inv | null>(null);
  const [dirty, setDirty] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [modal, setModal] = useState<null | 'pay' | 'remind' | 'credit'>(null);
  const [refs] = useLoad(() => api.get<{ units: { code: string }[]; vatRates: { rate: string; is_active: boolean }[] }>('/api/refs'), []);
  const n = (x: unknown) => (x === null || x === undefined || x === '' ? x : String(Number(x)));
  useEffect(() => { if (inv) { setD({ ...inv, lines: inv.lines.map((l, i) => ({ ...l, quantity: n(l.quantity), unit_price: n(l.unit_price), discount_pct: n(l.discount_pct), _k: i } as ILine)) }); setDirty(false); } }, [inv]);
  const totals = useMemo(() => { try { return d ? computeInvoiceTotals(d.lines, d.discount_pct, d.retention_pct) : null; } catch { return null; } }, [d]);
  const nums = useMemo(() => (d ? lineNumbers(d.lines) : []), [d]);
  if (!inv || !d) return <p className="muted">Chargement…</p>;
  const draft = inv.status === 'brouillon';
  const editable = draft && can('invoices.write');
  const linesLocked = inv.type === 'situation';
  const set = (p: Partial<Inv>) => { setD({ ...d, ...p }); setDirty(true); };
  const setLine = (i: number, p: Partial<ILine>) => set({ lines: d.lines.map((l, j) => (j === i ? { ...l, ...p } : l)) });
  const save = async () => {
    setErrs({});
    try { await api.put(`/api/invoices/${inv.id}`, { title: d.title, issue_date: d.issue_date, due_date: d.due_date, payment_terms: d.payment_terms, notes: d.notes, discount_pct: d.discount_pct, retention_pct: d.retention_pct,
      lines: d.lines.map(({ _k, id: _id, ...l }) => l) }); toast.ok('Brouillon enregistré.'); reload(); return true; }
    catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); return false; }
  };
  const title = `${INVOICE_TYPE[inv.type]} ${inv.number ?? '(brouillon)'}`;
  return <>
    <PageHeader title={title} sub={<>{inv.client_name}{inv.site_id && <> · <Link to={`/chantiers/${inv.site_id}`}>{inv.site_code}</Link></>}{inv.quote_id && <> · devis <Link to={`/devis/${inv.quote_id}`}>{inv.quote_number}</Link></>}
      {inv.credited_invoice_id && <> · avoir sur <Link to={`/factures/${inv.credited_invoice_id}`}>{inv.credited_number}</Link></>}{inv.statement && <> · situation {inv.statement.number}</>}</>}
      actions={<Link className="btn ghost" to="/factures">‹ Factures</Link>} />
    <div className="stick-actions">
      {editable && <button className="btn primary" disabled={!dirty} onClick={save}>{dirty ? 'Enregistrer' : 'Enregistré ✓'}</button>}
      <a className="btn" href={`/api/invoices/${inv.id}/pdf`} target="_blank" onClick={async (e) => { if (dirty) { e.preventDefault(); if (await save()) window.open(`/api/invoices/${inv.id}/pdf`, '_blank'); } }}>{draft ? 'Aperçu PDF' : 'PDF'}</a>
      {draft && inv.quote_id && can('invoices.write') && <ActionButton className="btn ghost" action={async () => { await api.post(`/api/invoices/${inv.id}/recompute-deductions`); reload(); }} ok="Déductions d'acompte recalculées.">Recalculer les acomptes déduits</ActionButton>}
      {draft && can('invoices.validate') && <ActionButton className="btn primary" confirmText="Valider la facture ? Elle recevra un numéro définitif et ne pourra plus être modifiée (correction uniquement par avoir)."
        action={async () => { if (dirty && !(await save())) throw new Error('Enregistrement impossible'); const r = await api.post<{ number: string }>(`/api/invoices/${inv.id}/validate`); toast.ok(`Facture validée : ${r.number}`); reload(); }}>Valider et numéroter</ActionButton>}
      {draft && can('invoices.write') && <ActionButton className="btn ghost" confirmText="Supprimer ce brouillon ?" action={async () => { await api.del(`/api/invoices/${inv.id}`); nav('/factures'); }}>Supprimer le brouillon</ActionButton>}
      {!draft && inv.type !== 'avoir' && can('invoices.validate') && Number(inv.balance) > 0.005 && <button className="btn primary" onClick={() => setModal('pay')}>+ Règlement</button>}
      {!draft && inv.type !== 'avoir' && can('invoices.write') && Number(inv.balance) > 0.005 && <button className="btn" onClick={() => setModal('remind')}>Relance…</button>}
      {!draft && inv.type !== 'avoir' && can('invoices.write') && <button className="btn ghost" onClick={() => setModal('credit')}>Établir un avoir…</button>}
    </div>
    {!draft && <p className="alert ok">Facture validée le {fmtDateTime(inv.validated_at)} : document définitif. Toute correction passe par un avoir.</p>}
    {linesLocked && draft && <p className="alert warn">Lignes issues de l'état de situation : modifiez l'avancement dans la situation du chantier.</p>}
    <div className="editor-grid">
      <div>
        <section className="card"><div className="form-grid">
          <Field label="Objet" wide><input disabled={!editable} value={d.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          <Field label="Date de facture" error={errs.issue_date}><input type="date" disabled={!editable} value={d.issue_date} onChange={(e) => set({ issue_date: e.target.value })} /></Field>
          <Field label="Échéance" error={errs.due_date}><input type="date" disabled={!editable} value={d.due_date} onChange={(e) => set({ due_date: e.target.value })} /></Field>
          <Field label="Remise globale %"><input disabled={!editable || linesLocked} value={Number(d.discount_pct).toString()} onChange={(e) => set({ discount_pct: e.target.value })} /></Field>
          <Field label="Retenue de garantie %"><input disabled={!editable} value={Number(d.retention_pct).toString()} onChange={(e) => set({ retention_pct: e.target.value })} /></Field>
        </div></section>
        <section className="card"><h2>Lignes</h2><div className="table-wrap"><table className="table lines-table"><thead><tr><th>N°</th><th>Désignation</th><th>U</th><th className="num">Qté</th><th className="num">PU HT</th><th className="num">TVA</th><th className="num">HT</th><th /></tr></thead><tbody>
          {d.lines.map((l, i) => { const ro = !editable || linesLocked || !!l.is_deduction; return <tr key={l._k} className={l.line_type + (l.is_deduction ? ' option' : '')}>
            <td className="mini">{nums[i]}</td>
            <td colSpan={l.line_type === 'item' ? 1 : 6}><input disabled={ro} value={l.designation} onChange={(e) => setLine(i, { designation: e.target.value })} />{l.description && <div className="mini">{l.description}</div>}{l.is_deduction && <span className="badge blue">déduction d'acompte</span>}</td>
            {l.line_type === 'item' && <>
              <td><select disabled={ro} value={l.unit_code ?? ''} onChange={(e) => setLine(i, { unit_code: e.target.value })}>{refs?.units.map((u) => <option key={u.code}>{u.code}</option>)}</select></td>
              <td><input className="num-in" disabled={ro} value={l.quantity ?? ''} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
              <td><input className="num-in" disabled={ro} value={l.unit_price ?? ''} onChange={(e) => setLine(i, { unit_price: e.target.value })} /></td>
              <td><select disabled={ro} value={l.vat_rate ? String(Number(l.vat_rate)) : ''} onChange={(e) => setLine(i, { vat_rate: e.target.value })}>{refs?.vatRates.filter((r) => r.is_active || Number(r.rate) === Number(l.vat_rate)).map((r) => <option key={r.rate} value={String(Number(r.rate))}>{Number(r.rate)} %</option>)}</select></td>
              <td className="amount">{totals ? fmtEur(totals.line_amounts[i]) : ''}</td></>}
            <td>{editable && !linesLocked && !l.is_deduction && <button className="btn ghost small" onClick={() => set({ lines: d.lines.filter((_, j) => j !== i) })}>✕</button>}</td></tr>; })}
        </tbody></table></div>
          {editable && !linesLocked && <div className="actions"><button className="btn small" onClick={() => set({ lines: [...d.lines, { line_type: 'item', level: 1, designation: '', description: '', unit_code: 'u', quantity: '1', unit_price: '', discount_pct: '0', vat_rate: '20', is_option: false, _k: Date.now() } as ILine] })}>+ Ligne</button>
            <button className="btn small" onClick={() => set({ lines: [...d.lines, { line_type: 'section', level: 1, designation: '', description: '', unit_code: null, quantity: null, unit_price: null, discount_pct: '0', vat_rate: null, is_option: false, _k: Date.now() } as ILine] })}>+ Titre</button></div>}
          {Object.entries(errs).filter(([k]) => k.startsWith('lines')).map(([k, m]) => <p key={k} className="field-error">Ligne {Number(k.split('.')[1]) + 1} : {m}</p>)}
        </section>
        <section className="card"><Field label="Conditions de règlement"><textarea rows={2} disabled={!editable} value={d.payment_terms} onChange={(e) => set({ payment_terms: e.target.value })} /></Field>
          <Field label="Notes"><textarea rows={2} disabled={!editable} value={d.notes} onChange={(e) => set({ notes: e.target.value })} /></Field></section>
        {!draft && <div className="split">
          <section className="card"><h2>Règlements</h2><table className="table compact"><tbody>{inv.payments.map((p) => <tr key={p.id}><td>{fmtDate(p.paid_on)}</td><td>{PAY_METHOD[p.method]}</td><td>{p.reference}</td><td className="num">{fmtEur(p.amount)}</td>
            <td>{can('invoices.validate') && <ActionButton className="btn ghost small" confirmText="Supprimer ce règlement (saisie erronée) ?" action={async () => { await api.del(`/api/invoices/${inv.id}/payments/${p.id}`); reload(); }}>✕</ActionButton>}</td></tr>)}
            {!inv.payments.length && <tr><td className="empty">Aucun règlement.</td></tr>}</tbody></table></section>
          <section className="card"><h2>Relances et avoirs</h2><table className="table compact"><tbody>
            {inv.reminders.map((r) => <tr key={r.id}><td>{fmtDate(r.sent_on)}</td><td>Relance {r.level} ({r.channel})</td><td>{r.note}</td><td><a className="btn ghost small" href={`/api/invoices/${inv.id}/reminder.pdf?level=${r.level}`} target="_blank">Lettre</a></td></tr>)}
            {inv.credits.map((c) => <tr key={c.id}><td>{fmtDate(c.issue_date)}</td><td colSpan={2}><Link to={`/factures/${c.id}`}>Avoir {c.number ?? '(brouillon)'}</Link></td><td className="num">{fmtEur(c.total_ttc)}</td></tr>)}
            {!inv.reminders.length && !inv.credits.length && <tr><td className="empty">—</td></tr>}</tbody></table></section>
        </div>}
      </div>
      <aside className="calc-panel"><section className="card sticky"><h2>Totaux</h2>
        {totals && <table className="calc-table"><tbody>
          {Number(totals.discount_amount) !== 0 && <tr><td>Remise</td><td>−{fmtEur(totals.discount_amount)}</td></tr>}
          {Number(totals.deductions_ht) !== 0 && <tr><td>Acomptes déduits HT</td><td>{fmtEur(totals.deductions_ht)}</td></tr>}
          <tr className="sub"><td>Total HT</td><td>{fmtEur(totals.total_ht)}</td></tr>
          {totals.vat.map((v) => <tr key={v.rate}><td>TVA {Number(v.rate)} %</td><td>{fmtEur(v.vat)}</td></tr>)}
          <tr className="total"><td>Total TTC</td><td>{fmtEur(totals.total_ttc)}</td></tr>
          {Number(totals.retention_amount) > 0 && <><tr><td>Retenue de garantie</td><td>−{fmtEur(totals.retention_amount)}</td></tr><tr className="sub"><td>Net à payer</td><td>{fmtEur(totals.net_to_pay)}</td></tr></>}
          {!draft && inv.type !== 'avoir' && <><tr><td>Réglé</td><td>{fmtEur(inv.paid)}</td></tr>{Number(inv.credited) > 0 && <tr><td>Avoirs</td><td>{fmtEur(inv.credited)}</td></tr>}<tr className="total"><td>Reste dû</td><td>{fmtEur(inv.balance)}</td></tr></>}
        </tbody></table>}
        {editable && <button className="btn primary block" disabled={!dirty} onClick={save}>{dirty ? 'Enregistrer' : 'Enregistré ✓'}</button>}
      </section></aside>
    </div>
    {modal === 'pay' && <PaymentForm inv={inv} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    {modal === 'remind' && <ReminderForm inv={inv} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    {modal === 'credit' && <Modal title="Établir un avoir" onClose={() => setModal(null)}><CreditForm onSubmit={async (b) => { const r = await api.post<{ id: string }>(`/api/invoices/${inv.id}/credit`, b); setModal(null); nav(`/factures/${r.id}`); }} /></Modal>}
  </>;
}

function PaymentForm({ inv, onClose, onDone }: { inv: Inv; onClose: () => void; onDone: () => void }) {
  const [b, setB] = useState({ paid_on: new Date().toISOString().slice(0, 10), amount: String(Number(inv.balance)), method: 'virement', reference: '' });
  return <Modal title="Enregistrer un règlement" onClose={onClose}><div className="form-grid">
    <Field label="Date"><input type="date" value={b.paid_on} onChange={(e) => setB({ ...b, paid_on: e.target.value })} /></Field>
    <Field label="Montant TTC"><input inputMode="decimal" value={b.amount} onChange={(e) => setB({ ...b, amount: e.target.value })} /></Field>
    <Field label="Mode"><select value={b.method} onChange={(e) => setB({ ...b, method: e.target.value })}>{Object.entries(PAY_METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
    <Field label="Référence"><input value={b.reference} onChange={(e) => setB({ ...b, reference: e.target.value })} placeholder="n° chèque, libellé virement…" /></Field></div>
    <p className="muted small">Reste dû : {fmtEur(inv.balance)}{Number(inv.retention_amount) > 0 && <> (dont retenue de garantie {fmtEur(Number(inv.retention_amount) - Number(inv.retention_paid ?? 0))} : mode « Libération retenue de garantie »)</>}.</p>
    <div className="actions end"><ActionButton className="btn primary" action={async () => { await api.post(`/api/invoices/${inv.id}/payments`, b); onDone(); }} ok="Règlement enregistré.">Enregistrer</ActionButton></div></Modal>;
}

function ReminderForm({ inv, onClose, onDone }: { inv: Inv; onClose: () => void; onDone: () => void }) {
  const next = Math.min(3, (inv.reminders.reduce((a, r) => Math.max(a, r.level), 0)) + 1);
  const [b, setB] = useState({ level: next, channel: 'email', note: '' });
  return <Modal title="Relance client" onClose={onClose}><div className="form-grid">
    <Field label="Niveau"><select value={b.level} onChange={(e) => setB({ ...b, level: Number(e.target.value) })}><option value={1}>1 – Rappel amiable</option><option value={2}>2 – Relance</option><option value={3}>3 – Mise en demeure</option></select></Field>
    <Field label="Canal"><select value={b.channel} onChange={(e) => setB({ ...b, channel: e.target.value })}><option value="email">E-mail</option><option value="courrier">Courrier</option><option value="recommande">Recommandé</option><option value="telephone">Téléphone</option></select></Field>
    <Field label="Note" wide><input value={b.note} onChange={(e) => setB({ ...b, note: e.target.value })} /></Field></div>
    <p className="muted small">Générez la lettre, relisez-la et envoyez-la vous-même ; puis enregistrez la relance pour garder l'historique.</p>
    <div className="actions end"><a className="btn" href={`/api/invoices/${inv.id}/reminder.pdf?level=${b.level}`} target="_blank">Voir la lettre</a>
      <ActionButton className="btn primary" action={async () => { await api.post(`/api/invoices/${inv.id}/reminders`, b); onDone(); }} ok="Relance enregistrée.">Enregistrer la relance</ActionButton></div></Modal>;
}

function CreditForm({ onSubmit }: { onSubmit: (b: { mode: string; reason: string }) => Promise<void> }) {
  const [b, setB] = useState({ mode: 'total', reason: '' });
  return <><div className="form-grid"><Field label="Type"><select value={b.mode} onChange={(e) => setB({ ...b, mode: e.target.value })}><option value="total">Avoir total (annule la facture)</option><option value="partiel">Avoir partiel (à compléter)</option></select></Field>
    <Field label="Motif" wide><input value={b.reason} onChange={(e) => setB({ ...b, reason: e.target.value })} /></Field></div>
    <p className="muted small">L'avoir est créé en brouillon, lié à la facture d'origine ; il reçoit un numéro AV à sa validation.</p>
    <div className="actions end"><ActionButton className="btn primary" action={() => onSubmit(b)}>Créer l'avoir</ActionButton></div></>;
}
