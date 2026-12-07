import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, fmtDate, fmtEur, fmtNum } from '../api';
import { useSession } from '../session';
import { ActionButton, Badge, Field, Modal, PageHeader, errorText, fieldErrors, toast, useLoad } from '../ui';
import { CONNECTOR_STATUS, PRICE_STATUS, VERIF } from '../labels';
import ImportDialog from '../ImportDialog';

interface Offer { id: string; supplier_id: string; supplier_name: string; designation: string; brand: string; manufacturer_ref: string; supplier_ref: string; ean: string; spec_key: string; characteristics: string; unit_code: string | null;
  pack_qty: string; pack_label: string; unit_price: string; price_status: string; price_date: string; valid_until: string | null; delivery_fee: string | null; free_delivery_from: string | null; lead_time_days: number | null; availability: string; agency: string; url: string; discount_pct: string;
  verification: { state: string; reason: string } }
interface CmpRow { offer: Offer; verification: { state: string; reason: string }; comparable: boolean; need: string; packs: string; bought: string; goods_ht: string; delivery_ht: string; total_ht: string; unit_cost_comparable: string; surplus: string; vs_planned: string | null }

export default function Comparator() {
  const { can } = useSession();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Offer[] | null>(null);
  const [need, setNeed] = useState({ spec_key: '', quantity: '', waste_pct: '5', planned_unit_cost: '' });
  const [cmp, setCmp] = useState<{ spec_key: string; unit_code: string | null; rows: CmpRow[]; cheapest_id: string | null; note: string | null } | null>(null);
  const [modal, setModal] = useState<null | 'offer' | 'import'>(null);
  const [apply, setApply] = useState<Offer | null>(null);
  const [connectors] = useLoad(() => api.get<{ code: string; label: string; kind: string; status: string }[]>('/api/watch/connectors').then((r) => r.filter((c) => c.kind === 'fournisseur')).catch(() => []), []);
  const search = async () => { try { setResults(await api.get<Offer[]>(`/api/comparator/search?q=${encodeURIComponent(q)}`)); } catch (e) { toast.err(errorText(e)); } };
  const compare = async (spec?: string) => {
    const body = { ...need, spec_key: spec ?? need.spec_key, planned_unit_cost: need.planned_unit_cost || null };
    if (spec) setNeed({ ...need, spec_key: spec });
    if (!body.quantity) return toast.err('Indiquez la quantité nécessaire.');
    try { setCmp(await api.post('/api/comparator/compare', body)); } catch (e) { toast.err(errorText(e)); }
  };
  return <>
    <PageHeader title="Comparateur de prix fournisseurs" sub="Prix relevés, importés ou saisis : chaque prix affiche sa source, sa date et son statut. Aucune commande n'est passée sans votre validation."
      actions={can('purchases.write') && <><button className="btn" onClick={() => setModal('import')}>Importer un tarif</button><button className="btn primary" onClick={() => setModal('offer')}>+ Saisir un prix</button></>} />
    {connectors && connectors.length > 0 && <section className="card"><h2>Sources fournisseurs</h2><div className="doc-list">{connectors.map((c) => <span key={c.code} className="chip">{c.label} <Badge map={CONNECTOR_STATUS} value={c.status} /></span>)}</div>
      <p className="muted small">Aucune connexion automatique aux espaces professionnels n'est active : importez les fichiers tarifs fournis par vos fournisseurs (Excel/CSV) ou saisissez les prix relevés. Voir docs/SERVICES_EXTERNES.md.</p></section>}
    <section className="card"><h2>1. Rechercher un produit</h2>
      <div className="filters"><input className="search" style={{ flex: 1 }} placeholder="Désignation, marque, réf. fabricant/fournisseur, EAN, clé d'équivalence…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && q.length >= 2 && search()} />
        <button className="btn primary" disabled={q.length < 2} onClick={search}>Rechercher</button></div>
      {results && <div className="table-wrap report-list"><table className="table"><thead><tr><th>Fournisseur</th><th>Produit</th><th>Clé d'équivalence</th><th className="num">Prix HT</th><th>Conditionnement</th><th>Statut</th><th /></tr></thead><tbody>
        {results.map((o) => <tr key={o.id}><td>{o.supplier_name}{o.agency && <div className="mini">{o.agency}</div>}</td><td>{o.designation}<div className="mini">{[o.brand, o.manufacturer_ref, o.supplier_ref, o.ean].filter(Boolean).join(' · ')}</div></td>
          <td>{o.spec_key ? <code>{o.spec_key}</code> : <span className="muted">non renseignée</span>}</td><td className="num">{fmtEur(o.unit_price)}<div className="mini">au {fmtDate(o.price_date)}</div></td><td>{fmtNum(o.pack_qty)} {o.unit_code} {o.pack_label}</td>
          <td><Badge map={PRICE_STATUS} value={o.price_status} /> <Badge map={VERIF} value={o.verification.state} /><div className="mini">{o.verification.reason}</div></td>
          <td>{o.spec_key && <button className="btn small" onClick={() => compare(o.spec_key)}>Comparer</button>}{can('prices.write') && can('prices.cost.read') && <button className="btn ghost small" onClick={() => setApply(o)}>→ Bibliothèque</button>}</td></tr>)}
        {!results.length && <tr><td colSpan={7} className="empty">Aucun prix trouvé. Importez un tarif ou saisissez un prix.</td></tr>}</tbody></table></div>}
    </section>
    <section className="card"><h2>2. Comparer pour un besoin chantier</h2>
      <p className="muted small">La comparaison ne rapproche que des produits ayant la même clé d'équivalence (validée par vous) et la même unité, jamais sur la seule ressemblance du nom.</p>
      <div className="filters"><Field label="Clé d'équivalence"><input value={need.spec_key} onChange={(e) => setNeed({ ...need, spec_key: e.target.value })} placeholder="ex. BA13-STD-2500x1200" /></Field>
        <Field label="Quantité nécessaire"><input inputMode="decimal" value={need.quantity} onChange={(e) => setNeed({ ...need, quantity: e.target.value })} /></Field>
        <Field label="Pertes %"><input inputMode="decimal" style={{ width: 60 }} value={need.waste_pct} onChange={(e) => setNeed({ ...need, waste_pct: e.target.value })} /></Field>
        {can('prices.cost.read') && <Field label="Prix prévu au chiffrage (/u)"><input inputMode="decimal" value={need.planned_unit_cost} onChange={(e) => setNeed({ ...need, planned_unit_cost: e.target.value })} /></Field>}
        <button className="btn primary" style={{ alignSelf: 'end' }} onClick={() => compare()}>Comparer</button></div>
      {cmp && <>
        {cmp.note && <p className="alert warn">{cmp.note}</p>}
        <div className="table-wrap"><table className="table"><thead><tr><th>Fournisseur</th><th>Produit</th><th className="num">À acheter</th><th className="num">Marchandise HT</th><th className="num">Livraison</th><th className="num">Total HT</th><th className="num">Coût réel /{cmp.unit_code}</th>{can('prices.cost.read') && <th className="num">vs prévu</th>}<th>Fiabilité</th><th /></tr></thead><tbody>
          {cmp.rows.map((r) => <tr key={r.offer.id} className={r.offer.id === cmp.cheapest_id ? 'best' : !r.comparable ? 'muted' : ''}>
            <td>{r.offer.supplier_name}{r.offer.id === cmp.cheapest_id && <span className="badge green">moins cher (vérifié)</span>}<div className="mini">{r.offer.lead_time_days != null ? `délai ${r.offer.lead_time_days} j` : ''} {r.offer.availability}</div></td>
            <td>{r.offer.designation}<div className="mini">{fmtNum(r.offer.pack_qty)} {r.offer.unit_code} / {r.offer.pack_label || 'unité'}</div></td>
            <td className="num">{r.packs} cond.<div className="mini">{fmtNum(r.bought)} pour {fmtNum(r.need)} (surplus {fmtNum(r.surplus)})</div></td>
            <td className="num">{fmtEur(r.goods_ht)}</td><td className="num">{fmtEur(r.delivery_ht)}</td><td className="num"><strong>{fmtEur(r.total_ht)}</strong></td><td className="num">{fmtEur(r.unit_cost_comparable)}</td>
            {can('prices.cost.read') && <td className={'num ' + (Number(r.vs_planned) > 0 ? 'text-err' : 'text-ok')}>{r.vs_planned !== null ? `${Number(r.vs_planned) > 0 ? '+' : ''}${fmtEur(r.vs_planned)}` : '—'}</td>}
            <td><Badge map={VERIF} value={r.verification.state} /><div className="mini">{r.verification.reason}</div>{!r.comparable && <div className="mini text-err">unité différente : non comparable</div>}</td>
            <td>{can('purchases.write') && r.comparable && <ActionButton className="btn small" confirmText={`Préparer une commande BROUILLON de ${r.packs} conditionnement(s) chez ${r.offer.supplier_name} ? Le prix devra être reconfirmé avant l'envoi.`}
              action={async () => { const x = await api.post<{ po_id: string }>('/api/comparator/to-order', { offer_id: r.offer.id, packs: r.packs }); nav(`/achats/commandes/${x.po_id}`); }}>Préparer la commande</ActionButton>}</td></tr>)}
        </tbody></table></div></>}
    </section>
    {modal === 'offer' && <OfferForm onClose={() => setModal(null)} onSaved={() => { setModal(null); if (q.length >= 2) search(); }} />}
    {modal === 'import' && <ImportDialog label="Importer un tarif fournisseur" url="/api/comparator/import" onClose={() => setModal(null)} onDone={() => { setModal(null); if (q.length >= 2) search(); }}
      help={<>Colonnes : <code>fournisseur, ref, designation, marque, ref_fabricant, ean, cle_equivalence, caracteristiques, unite, quantite_par_conditionnement, conditionnement, prix_ht, statut_prix, date_prix, validite, frais_livraison, franco, delai, disponibilite, agence, url</code>. Statut : catalogue, pro, negocie, estime ou non_verifie.</>} />}
    {apply && <ApplyToLibrary offer={apply} onClose={() => setApply(null)} />}
  </>;
}

function OfferForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [sups] = useLoad(() => api.get<{ id: string; name: string }[]>('/api/purchases/suppliers'), []);
  const [b, setB] = useState<Record<string, string>>({ supplier_id: '', designation: '', brand: '', manufacturer_ref: '', supplier_ref: '', ean: '', spec_key: '', characteristics: '', unit_code: 'u', pack_qty: '1', pack_label: '', unit_price: '',
    price_status: 'catalogue', price_date: new Date().toISOString().slice(0, 10), valid_until: '', delivery_fee: '', free_delivery_from: '', lead_time_days: '', availability: '', agency: '', url: '', discount_pct: '0' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const t = (k: string) => ({ value: b[k], onChange: (e: { target: { value: string } }) => setB({ ...b, [k]: e.target.value }) });
  return <Modal title="Saisir un prix relevé" onClose={onClose} wide><div className="form-grid">
    <Field label="Fournisseur *" error={errs.supplier_id}><select {...t('supplier_id')}><option value="">—</option>{sups?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
    <Field label="Désignation *" error={errs.designation} wide><input {...t('designation')} /></Field>
    <Field label="Marque"><input {...t('brand')} /></Field><Field label="Réf. fabricant"><input {...t('manufacturer_ref')} /></Field><Field label="Réf. fournisseur"><input {...t('supplier_ref')} /></Field>
    <Field label="EAN" error={errs.ean}><input {...t('ean')} /></Field>
    <Field label="Clé d'équivalence" hint="Même clé = produits interchangeables (vous la choisissez)"><input {...t('spec_key')} /></Field>
    <Field label="Caractéristiques" wide><input {...t('characteristics')} /></Field>
    <Field label="Unité"><input {...t('unit_code')} /></Field><Field label="Qté par conditionnement"><input {...t('pack_qty')} /></Field><Field label="Conditionnement"><input {...t('pack_label')} placeholder="ex. palette de 50" /></Field>
    <Field label="Prix HT du conditionnement *" error={errs.unit_price}><input inputMode="decimal" {...t('unit_price')} /></Field><Field label="Remise %"><input {...t('discount_pct')} /></Field>
    <Field label="Statut du prix *"><select {...t('price_status')}>{Object.entries(PRICE_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
    <Field label="Date du prix"><input type="date" {...t('price_date')} /></Field><Field label="Valable jusqu'au"><input type="date" {...t('valid_until')} /></Field>
    <Field label="Frais de livraison HT"><input {...t('delivery_fee')} /></Field><Field label="Franco à partir de"><input {...t('free_delivery_from')} /></Field><Field label="Délai (jours)"><input {...t('lead_time_days')} /></Field>
    <Field label="Disponibilité"><input {...t('availability')} /></Field><Field label="Agence"><input {...t('agency')} /></Field><Field label="Lien (URL)" error={errs.url}><input {...t('url')} /></Field></div>
    <div className="actions end"><button className="btn primary" onClick={async () => {
      setErrs({});
      try { const r = await api.post<{ price_alert: { message?: string } | null }>('/api/comparator/offers', { ...b, delivery_fee: b.delivery_fee || null, free_delivery_from: b.free_delivery_from || null, lead_time_days: b.lead_time_days || null, unit_code: b.unit_code || null });
        if (r.price_alert) toast.err(r.price_alert.message ?? 'Hausse de prix détectée.'); else toast.ok('Prix enregistré.'); onSaved(); }
      catch (e) { setErrs(fieldErrors(e)); toast.err(errorText(e)); } }}>Enregistrer</button></div></Modal>;
}

function ApplyToLibrary({ offer, onClose }: { offer: Offer; onClose: () => void }) {
  const [q, setQ] = useState(offer.designation.split(' ').slice(0, 2).join(' '));
  const [items] = useLoad(() => api.get<{ rows: { id: string; code: string; designation: string }[] }>(`/api/prices?q=${encodeURIComponent(q)}&pageSize=20`).then((r) => r.rows), [q]);
  const [item, setItem] = useState<{ id: string; components: { kind: string; designation: string; unit_cost: string | null }[] } | null>(null);
  return <Modal title="Mettre à jour un prix de la bibliothèque" onClose={onClose} wide>
    <p className="muted small">Prix de l'offre : {fmtEur(offer.unit_price)} pour {fmtNum(offer.pack_qty)} {offer.unit_code} ({offer.supplier_name}, {fmtDate(offer.price_date)}). L'ancien prix est conservé dans l'historique de l'ouvrage.</p>
    {offer.verification.state !== 'verifie' && <p className="alert warn">Ce prix n'est pas vérifié ({offer.verification.reason}) : l'ouvrage sera marqué « estimation ».</p>}
    <input className="search" style={{ width: '100%' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher l'ouvrage…" />
    <table className="table clickable"><tbody>{items?.map((i) => <tr key={i.id} onClick={async () => setItem({ id: i.id, components: (await api.get<{ components: { kind: string; designation: string; unit_cost: string | null }[] }>(`/api/prices/${i.id}`)).components })}><td><code>{i.code}</code></td><td>{i.designation}</td></tr>)}</tbody></table>
    {item && <><h3>Composant matériau à remplacer</h3><table className="table"><tbody>{item.components.map((c, idx) => c.kind === 'materiau' && <tr key={idx}><td>{c.designation}</td><td className="num">{fmtEur(c.unit_cost)}</td>
      <td><ActionButton className="btn small primary" confirmText="Remplacer le coût de ce composant par le prix de l'offre ?" action={async () => { const r = await api.post<{ previous_unit_cost: string; new_unit_cost: string }>('/api/comparator/apply-to-library', { offer_id: offer.id, item_id: item.id, component_index: idx }); toast.ok(`Prix mis à jour : ${fmtEur(r.previous_unit_cost)} → ${fmtEur(r.new_unit_cost)}`); onClose(); }}>Appliquer</ActionButton></td></tr>)}</tbody></table></>}
  </Modal>;
}
