import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, fmtEur, qs } from '../api';
import { useSession } from '../session';
import { ActionButton, Badge, Field, Modal, PageHeader, Tabs, errorText, fieldErrors, toast, useLoad } from '../ui';
import { CONNECTOR_STATUS, TENDER_STATUS } from '../labels';

type Tab = 'dossiers' | 'veille' | 'dpgf' | 'profil' | 'sources';
interface TenderRow { id: string; title: string; reference: string; buyer: string; status: string; deadline: string | null; amount_estimated: string | null; score: number | null; documents: string; deadline_passed: boolean; source: string; location: string }

export default function Tenders() {
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') as Tab) || 'dossiers';
  return <>
    <PageHeader title="Appels d'offres" sub="Veille, analyse du dossier, chiffrage DPGF et mémoire technique. Le dépôt de l'offre reste toujours une action de votre part sur la plateforme de l'acheteur." />
    <Tabs tabs={[['dossiers', 'Dossiers'], ['veille', 'Veille (annonces)'], ['dpgf', 'DPGF / BPU / DQE'], ['profil', 'Profil & références'], ['sources', 'Sources & profils de veille']]} value={tab} onChange={(t) => setSp({ tab: t })} />
    {tab === 'dossiers' && <Dossiers />}
    {tab === 'veille' && <Notices />}
    {tab === 'dpgf' && <DpgfList />}
    {tab === 'profil' && <Profile />}
    {tab === 'sources' && <Sources />}
  </>;
}

function Dossiers() {
  const { can } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ q: '', status: '' });
  const [rows] = useLoad(() => api.get<TenderRow[]>(`/api/tenders?${qs(f)}`), [f.q, f.status]);
  const [creating, setCreating] = useState(false);
  return <section className="card">
    <div className="filters"><input className="search" placeholder="Objet, acheteur, référence…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
      <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Tous les statuts</option>{Object.entries(TENDER_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      <span style={{ flex: 1 }} />{can('tenders.write') && <button className="btn primary" onClick={() => setCreating(true)}>+ Dossier</button>}</div>
    <div className="table-wrap"><table className="table clickable"><thead><tr><th>Objet</th><th>Acheteur</th><th>Date limite</th><th className="num">Montant estimé</th><th className="num">Score</th><th>Statut</th></tr></thead><tbody>
      {rows?.map((t) => <tr key={t.id} onClick={() => nav(`/appels-offres/${t.id}`)}><td>{t.title}<div className="mini">{t.reference}{t.location ? ` · ${t.location}` : ''} · {Number(t.documents)} pièce(s)</div></td><td>{t.buyer}</td>
        <td>{fmtDateTime(t.deadline)}{t.deadline_passed && <span className="badge red">dépassée</span>}</td><td className="num">{fmtEur(t.amount_estimated)}</td><td className="num">{t.score ?? '—'}</td><td><Badge map={TENDER_STATUS} value={t.status} /></td></tr>)}
      {rows && !rows.length && <tr><td colSpan={6} className="empty">Aucun dossier. Créez-en un, ou transformez une annonce de la veille.</td></tr>}</tbody></table></div>
    {creating && <TenderForm onClose={() => setCreating(false)} onSaved={(id) => nav(`/appels-offres/${id}`)} />}
  </section>;
}

interface Tender { id: string; title: string; reference: string; buyer: string; buyer_type: string; source: string; url: string; location: string; department: string; publication_date: string | null; deadline: string | null; visit_info: string;
  amount_estimated: string | null; notes: string; client_id: string | null; client_name: string | null; status: string; score: number | null; score_details: ScoreLine[]; result_notes: string; submitted_at: string | null; quote_id: string | null; quote_number: string | null;
  documents: { id: string; doc_type: string; original_name: string; pages: number | null; text_status: string; analysis: Analysis | null; articles: string; created_at: string }[]; dpgf: { id: string; original_name: string; status: string; created_at: string }[];
  checklist: { key: string; label: string; source: string | null; required: boolean; done: boolean }[] }
interface ScoreLine { criterion: string; points: number; max: number; reason: string }
interface Finding { value: string | null; page: number | null; excerpt: string | null; status: string }
type Analysis = Record<string, Finding | Finding[] | (Finding & { label: string })[]>;

function TenderForm({ t, onClose, onSaved }: { t?: Tender; onClose: () => void; onSaved: (id: string) => void }) {
  const [b, setB] = useState<Record<string, string>>({ title: t?.title ?? '', reference: t?.reference ?? '', buyer: t?.buyer ?? '', buyer_type: t?.buyer_type ?? '', source: t?.source ?? 'manuel', url: t?.url ?? '', location: t?.location ?? '',
    department: t?.department ?? '', publication_date: t?.publication_date ?? '', deadline: t?.deadline ? new Date(t.deadline).toISOString().slice(0, 16) : '', visit_info: t?.visit_info ?? '', amount_estimated: t?.amount_estimated ?? '', notes: t?.notes ?? '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const tx = (k: string) => ({ value: b[k], onChange: (e: { target: { value: string } }) => setB({ ...b, [k]: e.target.value }) });
  return <Modal title={t ? 'Modifier le dossier' : 'Nouveau dossier d\'appel d\'offres'} onClose={onClose} wide><div className="form-grid">
    <Field label="Objet *" error={errs.title} wide><input {...tx('title')} /></Field><Field label="Référence"><input {...tx('reference')} /></Field><Field label="Acheteur"><input {...tx('buyer')} /></Field>
    <Field label="Type d'acheteur"><input {...tx('buyer_type')} placeholder="ex. bailleur social, commune" /></Field><Field label="Lieu d'exécution"><input {...tx('location')} /></Field><Field label="Département"><input {...tx('department')} maxLength={3} /></Field>
    <Field label="Date limite (date et heure)" error={errs.deadline}><input type="datetime-local" {...tx('deadline')} /></Field><Field label="Publication"><input type="date" {...tx('publication_date')} /></Field>
    <Field label="Montant estimé HT"><input inputMode="decimal" {...tx('amount_estimated')} /></Field><Field label="Visite"><input {...tx('visit_info')} /></Field>
    <Field label="Lien vers la consultation" error={errs.url} wide><input {...tx('url')} placeholder="https://…" /></Field><Field label="Notes" wide><textarea rows={3} {...tx('notes')} /></Field></div>
    <div className="actions end"><button className="btn primary" onClick={async () => { setErrs({}); try { const r = t ? await api.put<{ id: string }>(`/api/tenders/${t.id}`, b) : await api.post<{ id: string }>('/api/tenders', b); toast.ok('Dossier enregistré.'); onSaved(r.id); } catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); } }}>Enregistrer</button></div></Modal>;
}

const A_LABELS: [string, string][] = [['object', 'Objet'], ['deadline', 'Date limite de remise'], ['visit', 'Visite'], ['execution_delay', 'Délai d\'exécution'], ['references', 'Références exigées'], ['insurance', 'Assurances'],
  ['penalties', 'Pénalités'], ['retention', 'Retenue de garantie'], ['payment', 'Délai de paiement'], ['advance', 'Avance'], ['variants', 'Variantes']];
const SourceTag = ({ f }: { f: Finding }) => f.page ? <span className="mini" title={f.excerpt ?? ''}> (p. {f.page})</span> : null;

export function TenderDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const nav = useNavigate();
  const [t, reload] = useLoad(() => api.get<Tender>(`/api/tenders/${id}`), [id]);
  const [tab, setTab] = useState<'analyse' | 'pieces' | 'checklist' | 'memoire'>('analyse');
  const [editing, setEditing] = useState(false);
  const [deposit, setDeposit] = useState(false);
  if (!t) return <p className="muted">Chargement…</p>;
  const analysis = t.documents.find((d) => d.analysis)?.analysis ?? null;
  const setStatus = async (status: string, extra: Record<string, unknown> = {}) => { try { await api.patch(`/api/tenders/${t.id}/status`, { status, ...extra }); reload(); toast.ok('Statut mis à jour.'); } catch (e) { toast.err(errorText(e)); } };
  const done = t.checklist.filter((c) => c.done).length;
  return <>
    <PageHeader title={t.title} sub={<>{t.buyer}{t.reference ? ` · réf. ${t.reference}` : ''} · date limite {fmtDateTime(t.deadline)}{t.url && <> · <a href={t.url} target="_blank" rel="noreferrer noopener">consultation en ligne ↗</a></>}</>}
      actions={<><Link className="btn ghost" to="/appels-offres">‹ Dossiers</Link><Badge map={TENDER_STATUS} value={t.status} />{can('tenders.write') && <button className="btn" onClick={() => setEditing(true)}>Modifier</button>}</>} />
    {can('tenders.write') && <div className="stick-actions"><span className="muted small">Statut :</span>
      {t.status === 'a_etudier' && <><button className="btn small primary" onClick={() => setStatus('a_chiffrer')}>Go : à chiffrer</button><button className="btn small" onClick={() => setStatus('abandonne', { result_notes: prompt('Motif de l\'abandon (facultatif) :') ?? undefined })}>No go : abandonner</button></>}
      {t.status === 'a_chiffrer' && <button className="btn small primary" onClick={() => setStatus('en_preparation')}>Chiffrage fait : préparer l'offre</button>}
      {t.status === 'en_preparation' && <button className="btn small primary" onClick={() => setDeposit(true)}>J'ai déposé l'offre…</button>}
      {t.status === 'depose' && <><button className="btn small primary" onClick={() => setStatus('gagne', { result_notes: prompt('Notes (montant attribué, classement…) :') ?? undefined })}>Gagné</button><button className="btn small" onClick={() => setStatus('perdu', { result_notes: prompt('Motif / classement / attributaire :') ?? undefined })}>Perdu</button></>}
      {['abandonne', 'perdu'].includes(t.status) && <button className="btn small ghost" onClick={() => setStatus('a_etudier')}>Rouvrir</button>}
      <span style={{ flex: 1 }} />{t.quote_id && <Link className="btn small" to={`/devis/${t.quote_id}`}>Devis {t.quote_number}</Link>}</div>}
    {t.submitted_at && <p className="alert ok">Dépôt déclaré le {fmtDateTime(t.submitted_at)}.</p>}
    {t.result_notes && <p className="alert">{t.result_notes}</p>}
    <div className="split">
      <section className="card"><h2>Score d'intérêt {t.score !== null && <span className={'score' + (t.score >= 60 ? ' hi' : '')}>{t.score}/100</span>}</h2>
        {t.score_details?.length ? <table className="table compact"><tbody>{t.score_details.map((s, i) => <tr key={i}><td>{s.criterion}</td><td className="num">{s.points > 0 ? '+' : ''}{s.points}{s.max ? ` / ${s.max}` : ''}</td><td className="mini">{s.reason}</td></tr>)}</tbody></table>
          : <p className="muted small">Score calculé pour les annonces issues de la veille. Il aide à trier, ce n'est pas une probabilité de gain.</p>}</section>
      <section className="card"><h2>Fiche</h2><dl className="kv"><dt>Montant estimé</dt><dd>{fmtEur(t.amount_estimated)}</dd><dt>Lieu</dt><dd>{t.location || t.department || '—'}</dd><dt>Visite</dt><dd>{t.visit_info || '—'}</dd><dt>Source</dt><dd>{t.source}</dd>
        <dt>Check-list</dt><dd>{done} / {t.checklist.length} point(s) vérifié(s)</dd></dl>{t.notes && <p style={{ whiteSpace: 'pre-wrap' }}>{t.notes}</p>}</section>
    </div>
    <Tabs tabs={[['analyse', 'Analyse du dossier'], ['pieces', `Pièces (${t.documents.length})`], ['checklist', `Check-list (${done}/${t.checklist.length})`], ['memoire', 'Mémoire technique']]} value={tab} onChange={setTab} />
    {tab === 'analyse' && (analysis ? <AnalysisView a={analysis} /> : <p className="card muted">Ajoutez le règlement de consultation (RC) en PDF dans « Pièces » : les informations clés (date limite, visite, critères, pièces exigées…) seront repérées avec leur numéro de page. Les points non trouvés restent « à vérifier ».</p>)}
    {tab === 'pieces' && <Pieces t={t} reload={reload} onDpgf={(did) => nav(`/dpgf/${did}`)} />}
    {tab === 'checklist' && <section className="card"><p className="muted small">Cochez au fur et à mesure. La check-list est construite à partir du RC (pièces exigées) et des étapes indispensables.</p>
      {t.checklist.map((c) => <label key={c.key} className="check block"><input type="checkbox" disabled={!can('tenders.write')} checked={c.done} onChange={async (e) => { await api.patch(`/api/tenders/${t.id}/checklist`, { key: c.key, done: e.target.checked }); reload(); }} />
        {c.label}{c.required && <span className="badge orange">obligatoire</span>}{c.source && <span className="mini"> ({c.source})</span>}</label>)}</section>}
    {tab === 'memoire' && <Memoire t={t} />}
    {editing && <TenderForm t={t} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
    {deposit && <Modal title="Déclarer le dépôt de l'offre" onClose={() => setDeposit(false)}>
      <p>L'application ne dépose jamais d'offre automatiquement. Confirmez que <strong>vous avez déposé vous-même</strong> l'offre complète et signée sur la plateforme de l'acheteur, et conservé l'accusé de réception.</p>
      {t.checklist.some((c) => c.required && !c.done) && <p className="alert warn">Attention : {t.checklist.filter((c) => c.required && !c.done).length} point(s) obligatoire(s) de la check-list ne sont pas cochés.</p>}
      <div className="actions end"><button className="btn ghost" onClick={() => setDeposit(false)}>Annuler</button><button className="btn primary" onClick={async () => { await setStatus('depose', { confirm_submitted: true }); setDeposit(false); }}>Je confirme avoir déposé l'offre</button></div></Modal>}
  </>;
}

function AnalysisView({ a }: { a: Analysis }) {
  const one = (k: string) => a[k] as Finding | undefined;
  const list = (k: string) => (a[k] as Finding[] | undefined) ?? [];
  return <>
    <section className="card"><h2>Informations clés</h2><p className="muted small">Repérage automatique dans le texte du RC/CCAP : à relire dans le document (page indiquée). « À vérifier » = non trouvé ou incomplet.</p>
      <table className="table"><tbody>{A_LABELS.map(([k, l]) => { const f = one(k); return <tr key={k}><td><strong>{l}</strong></td><td>{f?.value ? <>{f.value}<SourceTag f={f} /></> : <span className="badge orange">à vérifier</span>}{f?.status === 'a_verifier' && f.value && <span className="badge orange">à vérifier</span>}</td></tr>; })}
        <tr><td><strong>Critères de jugement</strong></td><td>{list('criteria').length ? list('criteria').map((c, i) => <div key={i}>{c.value}<SourceTag f={c} /></div>) : <span className="badge orange">à vérifier</span>}</td></tr>
        <tr><td><strong>Qualifications</strong></td><td>{list('qualifications').map((c, i) => <div key={i}>{c.value}<SourceTag f={c} /></div>)}{!list('qualifications').length && '—'}</td></tr>
        <tr><td><strong>Contraintes</strong></td><td>{list('constraints').map((c, i) => <div key={i}>{c.value}<SourceTag f={c} /></div>)}{!list('constraints').length && '—'}</td></tr>
      </tbody></table></section>
    <div className="split">
      <section className="card"><h2>Pièces demandées</h2><table className="table compact"><tbody>{(a.documents as (Finding & { label: string })[] ?? []).map((d) => <tr key={d.label}><td>{d.label}</td><td>{d.status === 'trouve' ? <span className="badge green">mentionnée{d.page ? ` p. ${d.page}` : ''}</span> : <span className="muted small">non repérée</span>}</td></tr>)}</tbody></table></section>
      <section className="card"><h2>Points d'attention</h2>{(a.out_of_scope as (Finding & { label: string })[] ?? []).length ? (a.out_of_scope as (Finding & { label: string })[]).map((o) => <p key={o.label} className="alert warn">Hors périmètre habituel : {o.label}<SourceTag f={o} /> → sous-traitance ou groupement à prévoir.</p>)
        : <p className="muted">Aucune prestation hors périmètre repérée (à confirmer à la lecture).</p>}</section>
    </div>
  </>;
}

function Pieces({ t, reload, onDpgf }: { t: Tender; reload: () => void; onDpgf: (id: string) => void }) {
  const { can } = useSession();
  const [type, setType] = useState('RC');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const upload = async (file: File) => {
    setBusy(true);
    try {
      if (['DPGF', 'BPU', 'DQE'].includes(type) && /\.xlsx$/i.test(file.name)) {
        const fd = new FormData(); fd.append('tender_id', t.id); fd.append('file', file);
        const r = await api.post<{ id: string; items: number; auto_priced: number }>('/api/dpgf/import', fd);
        toast.ok(`${type} importé : ${r.items} ligne(s), ${r.auto_priced} pré-chiffrée(s).`); onDpgf(r.id); return;
      }
      const fd = new FormData(); fd.append('doc_type', type); fd.append('file', file);
      const r = await api.post<{ text_status: string; pages: number; articles: number }>(`/api/tenders/${t.id}/documents`, fd);
      if (r.text_status === 'ok') toast.ok(`Document lu : ${r.pages} page(s)${r.articles ? `, ${r.articles} article(s) CCTP` : ''}.`);
      else if (r.text_status === 'sans_texte') toast.err('PDF sans texte (scan) : l\'analyse automatique est impossible, lisez-le manuellement.');
      else toast.ok('Document ajouté.');
      reload();
    } catch (e) { toast.err(errorText(e)); } finally { setBusy(false); if (ref.current) ref.current.value = ''; }
  };
  return <>
    {can('tenders.write') && <section className="card"><div className="filters"><select value={type} onChange={(e) => setType(e.target.value)}>{['RC', 'CCTP', 'CCAP', 'AE', 'DPGF', 'BPU', 'DQE', 'plan', 'autre'].map((x) => <option key={x}>{x}</option>)}</select>
      <input ref={ref} type="file" accept={['DPGF', 'BPU', 'DQE'].includes(type) ? '.xlsx,.pdf' : '.pdf,.docx,image/*'} hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      <button className="btn primary" disabled={busy} onClick={() => ref.current?.click()}>{busy ? 'Analyse en cours…' : 'Ajouter une pièce'}</button>
      <span className="muted small">PDF texte et Word sont analysés ; un DPGF/BPU/DQE Excel (.xlsx) ouvre le module de chiffrage.</span></div></section>}
    <section className="card"><table className="table"><thead><tr><th>Type</th><th>Fichier</th><th>Pages</th><th>Lecture</th><th /></tr></thead><tbody>
      {t.documents.map((d) => <tr key={d.id}><td><strong>{d.doc_type}</strong></td><td><a href={`/api/tenders/${t.id}/documents/${d.id}/file`} target="_blank">{d.original_name}</a></td><td>{d.pages ?? '—'}</td>
        <td>{d.text_status === 'ok' ? <span className="badge green">texte lu{Number(d.articles) ? ` · ${d.articles} articles` : ''}</span> : d.text_status === 'sans_texte' ? <span className="badge orange">scan sans texte</span> : <span className="badge grey">non analysé</span>}</td>
        <td>{Number(d.articles) > 0 && <button className="btn small" onClick={() => setOpen(d.id)}>Articles</button>}{can('tenders.write') && <ActionButton className="btn ghost small" confirmText="Retirer cette pièce ?" action={async () => { await api.del(`/api/tenders/${t.id}/documents/${d.id}`); reload(); }}>✕</ActionButton>}</td></tr>)}
      {t.dpgf.map((d) => <tr key={d.id}><td><strong>DPGF</strong></td><td><Link to={`/dpgf/${d.id}`}>{d.original_name}</Link></td><td /><td><span className="badge blue">{d.status}</span></td><td><Link className="btn small" to={`/dpgf/${d.id}`}>Chiffrer</Link></td></tr>)}
      {!t.documents.length && !t.dpgf.length && <tr><td colSpan={5} className="empty">Aucune pièce.</td></tr>}</tbody></table></section>
    {open && <Articles tenderId={t.id} docId={open} onClose={() => setOpen(null)} />}
  </>;
}

function Articles({ tenderId, docId, onClose }: { tenderId: string; docId: string; onClose: () => void }) {
  const [d] = useLoad(() => api.get<{ original_name: string; articles: { id: string; number: string; title: string; body: string; page: number; facts: Record<string, string[]> }[] }>(`/api/tenders/${tenderId}/documents/${docId}`), [docId]);
  const [q, setQ] = useState('');
  const list = d?.articles.filter((a) => !q || (a.number + a.title + a.body).toLowerCase().includes(q.toLowerCase()));
  return <Modal title={`Articles du CCTP – ${d?.original_name ?? ''}`} onClose={onClose} wide>
    <input className="search" style={{ width: '100%' }} placeholder="Rechercher dans le CCTP…" value={q} onChange={(e) => setQ(e.target.value)} />
    <div className="report-list" style={{ maxHeight: 500 }}>{list?.map((a) => <details key={a.id} className="card inner"><summary><strong>{a.number}</strong> {a.title} <span className="mini">p. {a.page}</span>
      {Object.entries(a.facts ?? {}).filter(([, v]) => v?.length).map(([k]) => <span key={k} className="badge blue">{k}</span>)}</summary>
      {Object.entries(a.facts ?? {}).filter(([, v]) => v?.length).map(([k, v]) => <p key={k} className="small"><strong>{k} :</strong> {v.join(' · ')}</p>)}
      <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{a.body}</p></details>)}</div></Modal>;
}

function Memoire({ t }: { t: Tender }) {
  const [specific, setSpecific] = useState('');
  const [preview, setPreview] = useState<{ missing: string[]; sections: { title: string; filled: boolean }[] } | null>(null);
  const download = async (format: 'docx' | 'pdf') => {
    try {
      const res = await fetch(`/api/watch/tenders/${t.id}/memoire`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-nivard-csrf': '1' }, body: JSON.stringify({ format, specific }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Erreur ${res.status}`);
      const blob = await res.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `memoire-technique.${format}`; a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { toast.err((e as Error).message); }
  };
  return <section className="card"><h2>Mémoire technique</h2>
    <p className="muted small">Trame construite à partir du profil entreprise, des références validées et des contraintes repérées dans le RC/CCTP (avec leur source). Les informations manquantes sont signalées « [À COMPLÉTER : …] » : rien n'est inventé. Le document est modifiable dans Word.</p>
    <Field label="Éléments propres à ce chantier (méthodologie, phasage, moyens dédiés…)"><textarea rows={5} value={specific} onChange={(e) => setSpecific(e.target.value)} /></Field>
    <div className="actions"><ActionButton className="btn" action={async () => setPreview(await api.post(`/api/watch/tenders/${t.id}/memoire`, { format: 'apercu', specific }))}>Vérifier le contenu</ActionButton>
      <button className="btn primary" onClick={() => download('docx')}>Télécharger (Word)</button><button className="btn" onClick={() => download('pdf')}>Télécharger (PDF)</button></div>
    {preview && <>{preview.missing.length > 0 && <div className="alert warn"><strong>À compléter ({preview.missing.length}) :</strong><ul>{preview.missing.map((m, i) => <li key={i}>{m}</li>)}</ul><Link to="/appels-offres?tab=profil">Compléter le profil entreprise</Link></div>}
      <table className="table compact"><tbody>{preview.sections.map((s, i) => <tr key={i}><td>{s.title}</td><td>{s.filled ? <span className="badge green">rédigé</span> : <span className="badge orange">à compléter</span>}</td></tr>)}</tbody></table></>}
  </section>;
}

interface Notice { id: string; source: string; source_id: string; title: string; buyer: string; publication_date: string | null; deadline: string | null; departments: string[]; amount: string | null; procedure: string; notice_kind: string; url: string;
  score: number | null; score_details: ScoreLine[]; status: string; duplicates: string; tender_id: string | null }
function Notices() {
  const { can } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ status: 'nouveau', min_score: '', q: '' });
  const [rows, reload] = useLoad(() => api.get<Notice[]>(`/api/watch/notices?${qs(f)}`), [f.status, f.min_score, f.q]);
  const [open, setOpen] = useState<Notice | null>(null);
  const setStatus = async (n: Notice, status: string) => { await api.patch(`/api/watch/notices/${n.id}`, { status }); reload(); };
  return <section className="card">
    <div className="filters"><input className="search" placeholder="Objet, acheteur…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
      <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Toutes</option><option value="nouveau">Nouvelles</option><option value="vu">Vues</option><option value="ignore">Ignorées</option><option value="converti">Transformées en dossier</option></select>
      <select value={f.min_score} onChange={(e) => setF({ ...f, min_score: e.target.value })}><option value="">Tout score</option><option value="40">≥ 40</option><option value="60">≥ 60</option><option value="75">≥ 75</option></select>
      <Link className="btn ghost small" to="/appels-offres?tab=sources">Lancer la veille / sources</Link></div>
    <div className="table-wrap"><table className="table clickable"><thead><tr><th className="num">Score</th><th>Annonce</th><th>Acheteur</th><th>Dépt</th><th>Date limite</th><th className="num">Montant</th><th /></tr></thead><tbody>
      {rows?.map((n) => <tr key={n.id} onClick={() => { setOpen(n); if (n.status === 'nouveau' && can('tenders.write')) setStatus(n, 'vu'); }}><td className="num"><span className={'score' + ((n.score ?? 0) >= 60 ? ' hi' : '')}>{n.score ?? '—'}</span></td>
        <td>{n.title}<div className="mini">{n.source.toUpperCase()} {n.source_id} · {n.notice_kind}{Number(n.duplicates) > 1 ? ` · ${n.duplicates} publications regroupées` : ''}</div></td><td>{n.buyer}</td><td>{n.departments.join(', ')}</td>
        <td>{fmtDateTime(n.deadline)}</td><td className="num">{fmtEur(n.amount)}</td><td>{n.tender_id ? <Link to={`/appels-offres/${n.tender_id}`} onClick={(e) => e.stopPropagation()}>dossier</Link> : ''}</td></tr>)}
      {rows && !rows.length && <tr><td colSpan={7} className="empty">Aucune annonce. La veille BOAMP se lance automatiquement toutes les 6 heures (si Internet est accessible), ou manuellement dans « Sources ».</td></tr>}</tbody></table></div>
    {open && <Modal title={open.title} onClose={() => { setOpen(null); reload(); }} wide>
      <dl className="kv"><dt>Acheteur</dt><dd>{open.buyer}</dd><dt>Procédure</dt><dd>{open.procedure || '—'}</dd><dt>Publication</dt><dd>{fmtDate(open.publication_date)}</dd><dt>Date limite</dt><dd>{fmtDateTime(open.deadline)}</dd>
        <dt>Montant</dt><dd>{open.amount ? fmtEur(open.amount) : 'non publié'}</dd><dt>Annonce</dt><dd>{open.url ? <a href={open.url} target="_blank" rel="noreferrer noopener">Voir l'annonce officielle ↗</a> : '—'}</dd></dl>
      <h3>Score : {open.score}/100 <span className="muted small">(aide au tri, pas une probabilité de gain)</span></h3>
      <table className="table compact"><tbody>{open.score_details.map((s, i) => <tr key={i}><td>{s.criterion}</td><td className="num">{s.points > 0 ? '+' : ''}{s.points}{s.max ? ` / ${s.max}` : ''}</td><td className="mini">{s.reason}</td></tr>)}</tbody></table>
      {can('tenders.write') && <div className="actions end">{open.status !== 'ignore' && <button className="btn ghost" onClick={async () => { await setStatus(open, 'ignore'); setOpen(null); }}>Ignorer</button>}
        <ActionButton className="btn primary" action={async () => { const r = await api.post<{ tender_id: string }>(`/api/watch/notices/${open.id}/to-tender`); nav(`/appels-offres/${r.tender_id}`); }}>Créer le dossier « à étudier »</ActionButton></div>}
    </Modal>}
  </section>;
}

function DpgfList() {
  const nav = useNavigate();
  const { can } = useSession();
  const [rows] = useLoad(() => api.get<{ id: string; original_name: string; tender_title: string | null; template: string; status: string; items: string; validated: string; created_at: string }[]>('/api/dpgf'), []);
  const ref = useRef<HTMLInputElement>(null);
  return <section className="card">
    <div className="filters"><p className="muted small" style={{ flex: 1 }}>Importez le DPGF, BPU ou DQE de l'acheteur (.xlsx). Les lignes sont rapprochées de la bibliothèque, contrôlées (unités, quantités, prix sous coût) ; vous validez, puis l'application produit une copie complétée en conservant la mise en forme du fichier d'origine.</p>
      {can('tenders.write') && can('prices.cost.read') && <><input ref={ref} type="file" accept=".xlsx" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const fd = new FormData(); fd.append('file', f); try { const r = await api.post<{ id: string }>('/api/dpgf/import', fd); nav(`/dpgf/${r.id}`); } catch (x) { toast.err(errorText(x)); } }} />
        <button className="btn primary" onClick={() => ref.current?.click()}>Importer un fichier</button></>}</div>
    <table className="table clickable"><thead><tr><th>Fichier</th><th>Dossier</th><th>Importé le</th><th className="num">Lignes validées</th></tr></thead><tbody>
      {rows?.map((r) => <tr key={r.id} onClick={() => nav(`/dpgf/${r.id}`)}><td>{r.original_name}</td><td>{r.tender_title ?? '—'}</td><td>{fmtDate(r.created_at)}</td><td className="num">{r.validated} / {r.items}</td></tr>)}
      {rows && !rows.length && <tr><td colSpan={4} className="empty">Aucun import.</td></tr>}</tbody></table>
  </section>;
}

const PROFILE_FIELDS: [string, string][] = [['presentation', 'Présentation de l\'entreprise'], ['workforce', 'Effectifs'], ['human_means', 'Moyens humains (encadrement, compagnons, qualifications)'], ['equipment', 'Moyens matériels'],
  ['qualifications', 'Qualifications (Qualibat…)'], ['certifications', 'Certifications, assurances'], ['methodology', 'Méthodologie générale'], ['site_organisation', 'Organisation de chantier'], ['safety', 'Hygiène et sécurité'],
  ['cleanliness_waste', 'Propreté, gestion des déchets'], ['self_checks', 'Autocontrôles, qualité'], ['interfaces', 'Gestion des interfaces avec les autres lots'], ['doe_reception', 'Réception, DOE, levée des réserves']];
function Profile() {
  const { can } = useSession();
  const [p, reloadP] = useLoad(() => api.get<Record<string, string>>('/api/watch/profile'), []);
  const [refs, reloadR] = useLoad(() => api.get<{ id: string; title: string; client: string; location: string; year: number | null; amount_ht: string | null; trades: string[]; description: string; validated: boolean }[]>('/api/watch/references'), []);
  const [d, setD] = useState<Record<string, string> | null>(null);
  const [edit, setEdit] = useState<Record<string, unknown> | null>(null);
  const cur = d ?? p;
  const w = can('settings.write');
  if (!cur) return <p className="muted">Chargement…</p>;
  return <>
    <section className="card"><div className="card-head"><h2>Profil entreprise (mémoires techniques)</h2>{w && d && <ActionButton className="btn primary" action={async () => { await api.put('/api/watch/profile', d); setD(null); reloadP(); }} ok="Profil enregistré.">Enregistrer</ActionButton>}</div>
      <p className="muted small">Rédigez une fois des textes exacts et vérifiables ; ils alimentent chaque mémoire technique. Laissez vide ce que vous ne voulez pas affirmer.</p>
      <div className="form-grid">{PROFILE_FIELDS.map(([k, l]) => <Field key={k} label={l} wide><textarea rows={3} disabled={!w} value={cur[k] ?? ''} onChange={(e) => setD({ ...cur, [k]: e.target.value })} /></Field>)}</div></section>
    <section className="card"><div className="card-head"><h2>Références de chantiers</h2>{w && <button className="btn small primary" onClick={() => setEdit({ title: '', client: '', location: '', year: new Date().getFullYear(), amount_ht: '', trades: [], description: '', validated: false })}>+ Référence</button>}</div>
      <p className="muted small">Seules les références « validées » (exactes et vérifiables) sont reprises dans les mémoires et prises en compte dans le score.</p>
      <table className="table"><thead><tr><th>Chantier</th><th>Client</th><th>Année</th><th className="num">Montant HT</th><th>Métiers</th><th /></tr></thead><tbody>
        {refs?.map((r) => <tr key={r.id}><td>{r.title}<div className="mini">{r.location}</div></td><td>{r.client}</td><td>{r.year}</td><td className="num">{fmtEur(r.amount_ht)}</td><td>{r.trades.join(', ')}</td>
          <td>{r.validated ? <span className="badge green">validée</span> : <span className="badge orange">à valider</span>}{w && <button className="btn ghost small" onClick={() => setEdit({ ...r, amount_ht: r.amount_ht ?? '' })}>Modifier</button>}</td></tr>)}
        {refs && !refs.length && <tr><td colSpan={6} className="empty">Aucune référence.</td></tr>}</tbody></table></section>
    {edit && <Modal title="Référence" onClose={() => setEdit(null)}><div className="form-grid">
      {(['title', 'client', 'location'] as const).map((k) => <Field key={k} label={{ title: 'Chantier *', client: 'Client / maître d\'ouvrage', location: 'Lieu' }[k]} wide={k === 'title'}><input value={String(edit[k] ?? '')} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></Field>)}
      <Field label="Année"><input type="number" value={String(edit.year ?? '')} onChange={(e) => setEdit({ ...edit, year: e.target.value ? Number(e.target.value) : null })} /></Field>
      <Field label="Montant HT"><input value={String(edit.amount_ht ?? '')} onChange={(e) => setEdit({ ...edit, amount_ht: e.target.value })} /></Field>
      <Field label="Métiers (codes, séparés par des virgules)" hint="ex. PEIN, CLOI, CARR"><input value={(edit.trades as string[]).join(', ')} onChange={(e) => setEdit({ ...edit, trades: e.target.value.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean) })} /></Field>
      <Field label="Description" wide><textarea rows={3} value={String(edit.description ?? '')} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={!!edit.validated} onChange={(e) => setEdit({ ...edit, validated: e.target.checked })} /> Référence exacte et vérifiable (validée)</label></div>
      <div className="actions end">{typeof edit.id === 'string' && <ActionButton className="btn ghost" confirmText="Supprimer cette référence ?" action={async () => { await api.del(`/api/watch/references/${edit.id}`); setEdit(null); reloadR(); }}>Supprimer</ActionButton>}
        <ActionButton className="btn primary" action={async () => { const body = { ...edit, amount_ht: edit.amount_ht || null }; if (edit.id) await api.put(`/api/watch/references/${edit.id}`, body); else await api.post('/api/watch/references', body); setEdit(null); reloadR(); }} ok="Référence enregistrée.">Enregistrer</ActionButton></div></Modal>}
  </>;
}

interface Watch { id: string; name: string; keywords: string[]; exclude_words: string[]; departments: string[]; cpv: string[]; min_amount: string | null; max_amount: string | null; market_scope: string; buyer_types: string[]; active: boolean }
function Sources() {
  const { can } = useSession();
  const [cons, reloadC] = useLoad(() => api.get<{ code: string; kind: string; label: string; access_mode: string; status: string; enabled: boolean; config: Record<string, unknown>; last_run_at: string | null; last_error: string | null; last_result: Record<string, number> | null; notes: string }[]>('/api/watch/connectors'), []);
  const [watches, reloadW] = useLoad(() => api.get<Watch[]>('/api/watch/watches'), []);
  const [edit, setEdit] = useState<Record<string, string | boolean> | null>(null);
  const toW = (w: Watch) => ({ id: w.id, name: w.name, keywords: w.keywords.join(', '), exclude_words: w.exclude_words.join(', '), departments: w.departments.join(', '), cpv: w.cpv.join(', '), min_amount: w.min_amount ?? '', max_amount: w.max_amount ?? '', market_scope: w.market_scope, active: w.active });
  const arr = (s: unknown) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return <>
    <section className="card"><h2>Sources</h2><p className="muted small">Chaque source affiche son état réel. Les plateformes sans accès public autorisé ne sont pas interrogées : utilisez leurs alertes e-mail et créez le dossier manuellement.</p>
      <table className="table"><thead><tr><th>Source</th><th>Type</th><th>État</th><th>Dernier passage</th><th /></tr></thead><tbody>
        {cons?.map((c) => <tr key={c.code}><td><strong>{c.label}</strong><div className="mini">{c.notes}</div></td><td>{c.kind === 'ao' ? 'Appels d\'offres' : 'Fournisseur'}</td>
          <td><Badge map={CONNECTOR_STATUS} value={c.status} />{c.last_error && <div className="mini text-err">{c.last_error}</div>}</td>
          <td>{fmtDateTime(c.last_run_at)}{c.last_result && <div className="mini">{Object.entries(c.last_result).map(([k, v]) => `${k} : ${v}`).join(' · ')}</div>}</td>
          <td>{c.code === 'boamp' && can('tenders.write') && c.enabled && <ActionButton className="btn small primary" action={async () => { const r = await api.post<{ status: string; error?: string; created?: number }>(`/api/watch/connectors/${c.code}/run`); if (r.error) toast.err(r.error); else toast.ok(`Veille terminée : ${r.created ?? 0} nouvelle(s) annonce(s).`); reloadC(); }}>Lancer maintenant</ActionButton>}
            {can('settings.write') && c.access_mode === 'api_publique' && <button className="btn ghost small" onClick={async () => { await api.patch(`/api/watch/connectors/${c.code}`, { enabled: !c.enabled }); reloadC(); }}>{c.enabled ? 'Désactiver' : 'Activer'}</button>}</td></tr>)}</tbody></table></section>
    <section className="card"><div className="card-head"><h2>Profils de veille</h2>{can('tenders.write') && <button className="btn small primary" onClick={() => setEdit({ name: '', keywords: '', exclude_words: '', departments: '', cpv: '', min_amount: '', max_amount: '', market_scope: 'public', active: true })}>+ Profil</button>}</div>
      <table className="table"><tbody>{watches?.map((w) => <tr key={w.id}><td><strong>{w.name}</strong> {w.active ? <span className="badge green">actif</span> : <span className="badge grey">inactif</span>}<div className="mini">Mots-clés : {w.keywords.join(', ')}</div><div className="mini">Départements : {w.departments.join(', ')} · {fmtEur(w.min_amount)} – {fmtEur(w.max_amount)}</div></td>
        <td>{can('tenders.write') && <button className="btn ghost small" onClick={() => setEdit(toW(w))}>Modifier</button>}</td></tr>)}</tbody></table></section>
    {edit && <Modal title="Profil de veille" onClose={() => setEdit(null)} wide><div className="form-grid">
      <Field label="Nom" wide><input value={String(edit.name)} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
      <Field label="Mots-clés (virgules)" wide><textarea rows={2} value={String(edit.keywords)} onChange={(e) => setEdit({ ...edit, keywords: e.target.value })} /></Field>
      <Field label="Mots exclus" wide><input value={String(edit.exclude_words)} onChange={(e) => setEdit({ ...edit, exclude_words: e.target.value })} /></Field>
      <Field label="Départements" wide><input value={String(edit.departments)} onChange={(e) => setEdit({ ...edit, departments: e.target.value })} /></Field>
      <Field label="Codes CPV" wide><input value={String(edit.cpv)} onChange={(e) => setEdit({ ...edit, cpv: e.target.value })} /></Field>
      <Field label="Montant min HT"><input value={String(edit.min_amount)} onChange={(e) => setEdit({ ...edit, min_amount: e.target.value })} /></Field><Field label="Montant max HT"><input value={String(edit.max_amount)} onChange={(e) => setEdit({ ...edit, max_amount: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={!!edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Actif</label></div>
      <div className="actions end"><ActionButton className="btn primary" action={async () => {
        const body = { name: edit.name, keywords: arr(edit.keywords), exclude_words: arr(edit.exclude_words), departments: arr(edit.departments), cpv: arr(edit.cpv), min_amount: edit.min_amount || null, max_amount: edit.max_amount || null, market_scope: edit.market_scope, buyer_types: [], active: edit.active };
        if (edit.id) await api.put(`/api/watch/watches/${edit.id}`, body); else await api.post('/api/watch/watches', body); setEdit(null); reloadW(); }} ok="Profil enregistré.">Enregistrer</ActionButton></div></Modal>}
  </>;
}
