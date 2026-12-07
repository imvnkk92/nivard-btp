import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useSession } from '../session';
import { Field, PageHeader, errorText, fieldErrors, toast } from '../ui';

type S = Record<string, string>;
interface Refs { vatRates: { id: number; rate: string; label: string; legal_note: string; is_active: boolean }[]; units: { code: string; label: string; decimals: number }[]; sequences: { doc_type: string; prefix: string; padding: number; label: string; last_number: number | null }[] }

const SECTIONS: { title: string; fields: [string, string, { type?: string; wide?: boolean; area?: boolean; hint?: string }?][] }[] = [
  { title: 'Identité', fields: [['legal_name', 'Raison sociale *'], ['legal_form', 'Forme juridique'], ['share_capital', 'Capital social'], ['manager_name', 'Gérant'], ['siret', 'SIRET', { hint: '14 chiffres' }], ['ape_code', 'Code APE'], ['rcs', 'RCS (ville)'], ['vat_number', 'N° TVA intracommunautaire', { hint: 'Format FR + 11 chiffres — vérifiez sur vos documents officiels' }]] },
  { title: 'Coordonnées', fields: [['address_line1', 'Adresse', { wide: true }], ['address_line2', 'Complément', { wide: true }], ['postal_code', 'Code postal'], ['city', 'Ville'], ['country', 'Pays'], ['phone', 'Téléphone'], ['email', 'E-mail', { type: 'email' }], ['website', 'Site web']] },
  { title: 'Banque (imprimée sur les factures)', fields: [['bank_name', 'Banque'], ['iban', 'IBAN'], ['bic', 'BIC']] },
  { title: 'Assurance décennale (mention obligatoire)', fields: [['insurer_name', 'Assureur'], ['insurance_policy', 'N° de police'], ['insurance_coverage', 'Couverture géographique', { wide: true }]] },
  { title: 'Valeurs par défaut des documents', fields: [['quote_validity_days', 'Validité des devis (jours)', { type: 'number' }], ['payment_terms', 'Conditions de règlement', { wide: true, area: true }], ['late_penalty_text', 'Pénalités de retard', { wide: true, area: true }], ['quote_footer', 'Pied de page devis', { wide: true, area: true }], ['invoice_footer', 'Pied de page factures', { wide: true, area: true }], ['general_conditions', 'Conditions générales', { wide: true, area: true }]] },
  { title: 'Chiffrage par défaut', fields: [['default_hourly_rate', 'Taux horaire main-d\'œuvre HT (€)', { type: 'number' }], ['default_site_costs_pct', 'Frais de chantier (% du déboursé sec)', { type: 'number' }], ['default_overhead_pct', 'Frais généraux (% du déboursé)', { type: 'number' }], ['default_margin_pct', 'Marge cible (% du prix de vente)', { type: 'number', hint: 'Taux de marque : 20 % → achat 100 € vendu 125 €' }], ['min_margin_alert_pct', 'Alerte si marge < (%)', { type: 'number' }]] },
  { title: 'Devis', fields: [['default_deposit_pct', 'Acompte à la commande par défaut (%)', { type: 'number' }], ['quote_intro_particulier', 'Introduction – particulier', { wide: true, area: true }], ['quote_intro_professionnel', 'Introduction – professionnel', { wide: true, area: true }], ['quote_intro_marche_public', 'Introduction – marché public', { wide: true, area: true }]] },
  { title: 'Chantiers, heures et achats', fields: [['overtime_multiplier', 'Coefficient heures supplémentaires', { type: 'number', hint: 'ex. 1,25' }], ['price_increase_alert_pct', 'Alerte hausse de prix fournisseur au-delà de (%)', { type: 'number' }], ['price_validity_days', 'Prix fournisseur considéré périmé après (jours)', { type: 'number' }]] },
  { title: 'Facturation', fields: [['default_retention_pct', 'Retenue de garantie par défaut (%, marchés pro/publics)', { type: 'number', hint: '5 % maximum' }], ['vat_on_debits', 'TVA sur les débits (sinon : TVA sur les encaissements, cas usuel des travaux)', { type: 'bool', wide: true }]] },
  { title: 'Comptabilité (export)', fields: [['acc_customers', 'Clients (411)'], ['acc_suppliers', 'Fournisseurs (401)'], ['acc_sales', 'Ventes travaux (704)'], ['acc_vat_collected', 'TVA collectée (4457)'], ['acc_vat_deductible', 'TVA déductible (4456)'], ['acc_purchases', 'Achats matériaux (601/607)'], ['acc_subcontracting', 'Sous-traitance (604/611)'], ['acc_other_purchases', 'Autres achats (606)'], ['acc_bank', 'Banque (512)'], ['acc_retention', 'Retenues de garantie (4117)']] },
];

export default function Settings() {
  const { can } = useSession();
  const ro = !can('settings.write');
  const [s, setS] = useState<S | null>(null);
  const [refs, setRefs] = useState<Refs | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [logoV, setLogoV] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  // NUMERIC arrive en chaîne exacte ("20.000") : affichage simplifié ("20")
  const clean = (x: S) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+\.\d+$/.test(v) ? String(Number(v)) : v])) as S;
  const load = () => { api.get<S>('/api/settings').then((x) => setS(clean(x))); api.get<Refs>('/api/refs').then(setRefs); };
  useEffect(load, []);
  if (!s || !refs) return <p className="muted">Chargement…</p>;

  const save = async (e: FormEvent) => {
    e.preventDefault(); setSaving(true); setErrs({});
    try { setS(clean(await api.put<S>('/api/settings', s))); toast.ok('Paramètres enregistrés.'); }
    catch (err) { setErrs(fieldErrors(err)); toast.err(errorText(err)); }
    finally { setSaving(false); }
  };
  const uploadLogo = async (f: File) => {
    const fd = new FormData(); fd.append('file', f);
    try { await api.post('/api/settings/logo', fd); toast.ok('Logo mis à jour.'); setLogoV(Date.now()); load(); }
    catch (err) { toast.err(errorText(err)); }
  };
  const removeLogo = async () => { await api.del('/api/settings/logo'); toast.ok('Logo retiré.'); load(); };
  const input = (k: string, o: { type?: string; area?: boolean } = {}) => o.type === 'bool'
    ? <label className="check"><input type="checkbox" checked={String(s[k]) === 'true'} disabled={ro} onChange={(e) => setS({ ...s, [k]: String(e.target.checked) })} /> Oui</label>
    : o.area
    ? <textarea rows={3} value={s[k] ?? ''} disabled={ro} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
    : <input type={o.type ?? 'text'} step="any" value={s[k] ?? ''} disabled={ro} onChange={(e) => setS({ ...s, [k]: e.target.value })} />;

  return (
    <>
      <PageHeader title="Paramètres de l'entreprise" sub="Ces informations alimentent l'en-tête et le pied de page de tous les documents." />
      <section className="card">
        <h2>Logo</h2>
        <div className="logo-row">
          <div className="logo-box">{s.logo_file_id ? <img src={`/api/settings/logo?v=${logoV}${s.logo_file_id}`} alt="Logo de l'entreprise" /> : <span className="muted">Aucun logo</span>}</div>
          {!ro && <div className="actions">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg" hidden onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
            <button className="btn" onClick={() => fileRef.current?.click()}>Importer un logo (PNG/JPEG, 5 Mo max)</button>
            {s.logo_file_id && <button className="btn ghost" onClick={removeLogo}>Retirer</button>}
          </div>}
        </div>
      </section>
      <form onSubmit={save}>
        {SECTIONS.map((sec) => (
          <section className="card" key={sec.title}>
            <h2>{sec.title}</h2>
            <div className="form-grid">
              {sec.fields.map(([k, label, o]) => <Field key={k} label={label} error={errs[k]} hint={o?.hint} wide={o?.wide}>{input(k, o)}</Field>)}
              {sec.title.startsWith('Valeurs') && (
                <Field label="TVA par défaut" error={errs.default_vat_rate}>
                  <select value={Number(s.default_vat_rate)} disabled={ro} onChange={(e) => setS({ ...s, default_vat_rate: e.target.value })}>
                    {refs.vatRates.filter((v) => v.is_active).map((v) => <option key={v.id} value={Number(v.rate)}>{v.label}</option>)}
                  </select>
                </Field>
              )}
            </div>
          </section>
        ))}
        {!ro && <div className="sticky-save"><button className="btn primary" disabled={saving}>{saving ? 'Enregistrement…' : 'Enregistrer les paramètres'}</button></div>}
      </form>
      <VatRates refs={refs} ro={ro} reload={load} />
      <Sequences refs={refs} ro={ro} reload={load} />
    </>
  );
}

function VatRates({ refs, ro, reload }: { refs: Refs; ro: boolean; reload: () => void }) {
  const [n, setN] = useState({ rate: '', label: '', legal_note: '' });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    try { await api.post('/api/refs/vat-rates', n); setN({ rate: '', label: '', legal_note: '' }); toast.ok('Taux ajouté.'); reload(); } catch (err) { toast.err(errorText(err)); }
  };
  const toggle = async (id: number, is_active: boolean) => { try { await api.patch(`/api/refs/vat-rates/${id}`, { is_active }); reload(); } catch (err) { toast.err(errorText(err)); } };
  return (
    <section className="card">
      <h2>Taux de TVA</h2>
      <p className="muted">Un taux utilisé n'est jamais supprimé, seulement désactivé, pour préserver les documents existants. Les taux réduits exigent l'attestation du client : vérifiez l'éligibilité à chaque chantier.</p>
      <table className="table"><thead><tr><th>Taux</th><th>Libellé</th><th>Mention imprimée</th><th>Actif</th></tr></thead><tbody>
        {refs.vatRates.map((v) => <tr key={v.id}><td className="num">{Number(v.rate).toLocaleString('fr-FR')} %</td><td>{v.label}</td><td className="muted">{v.legal_note}</td>
          <td><input type="checkbox" checked={v.is_active} disabled={ro} onChange={(e) => toggle(v.id, e.target.checked)} /></td></tr>)}
      </tbody></table>
      {!ro && <form className="inline-form" onSubmit={add}>
        <input placeholder="Taux %" type="number" step="0.01" required value={n.rate} onChange={(e) => setN({ ...n, rate: e.target.value })} />
        <input placeholder="Libellé" required value={n.label} onChange={(e) => setN({ ...n, label: e.target.value })} />
        <input placeholder="Mention légale (facultatif)" value={n.legal_note} onChange={(e) => setN({ ...n, legal_note: e.target.value })} />
        <button className="btn">Ajouter</button>
      </form>}
    </section>
  );
}

function Sequences({ refs, ro, reload }: { refs: Refs; ro: boolean; reload: () => void }) {
  const [edit, setEdit] = useState<Record<string, { prefix: string; padding: number }>>({});
  const year = new Date().getFullYear();
  const save = async (doc: string) => {
    try { await api.put(`/api/refs/sequences/${doc}`, edit[doc]); toast.ok('Format enregistré.'); setEdit({}); reload(); } catch (err) { toast.err(errorText(err)); }
  };
  return (
    <section className="card">
      <h2>Numérotation des documents</h2>
      <p className="muted">Numéros chronologiques, uniques et sans trou, attribués à la validation. Le format ne peut changer qu'avant le premier numéro de l'année.</p>
      <table className="table"><thead><tr><th>Document</th><th>Format</th><th>Dernier n° {year}</th><th></th></tr></thead><tbody>
        {refs.sequences.map((q) => {
          const e = edit[q.doc_type];
          return <tr key={q.doc_type}><td>{q.label}</td>
            <td>{e ? <span className="inline-form"><input value={e.prefix} size={5} onChange={(x) => setEdit({ [q.doc_type]: { ...e, prefix: x.target.value } })} />
              <input type="number" min={3} max={8} value={e.padding} onChange={(x) => setEdit({ [q.doc_type]: { ...e, padding: Number(x.target.value) } })} /></span>
              : <code>{q.prefix}{year}-{'0'.repeat(q.padding - 1)}1</code>}</td>
            <td className="num">{q.last_number ?? 0}</td>
            <td>{!ro && (e ? <button className="btn small" onClick={() => save(q.doc_type)}>OK</button>
              : <button className="btn ghost small" disabled={!!q.last_number} onClick={() => setEdit({ [q.doc_type]: { prefix: q.prefix, padding: q.padding } })}>Modifier</button>)}</td></tr>;
        })}
      </tbody></table>
    </section>
  );
}
