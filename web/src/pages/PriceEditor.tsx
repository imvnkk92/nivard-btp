import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDateTime, fmtEur, fmtNum, fmtPct } from '../api';
import { useSession } from '../session';
import { Field, PageHeader, errorText, fieldErrors, toast } from '../ui';
import { computePrice, COMPONENT_KINDS, COMPONENT_LABELS, type ComponentKind, type PricingResult } from '../../../shared/pricing';
import { RELIABILITY } from './Prices';

interface Comp { kind: ComponentKind; designation: string; unit_code: string | null; quantity: string; waste_pct: string; unit_cost: string | null; supplier_id: string | null; supplier_ref: string }
interface Item {
  code: string; trade_code: string; family: string; designation: string; description: string; observations: string; unit_code: string;
  pricing_method: 'marge' | 'coefficient' | 'prix_cible'; site_costs_pct: string; overhead_pct: string; margin_pct: string; coefficient: string; target_price: string;
  public_price_ht: string; source: string; reliability: string; price_date: string; zone: string; components: Comp[];
}
interface Refs { trades: { code: string; label: string }[]; units: { code: string; label: string }[] }
interface Hist { at: string; reason: string; debourse_sec: string; prix_revient: string; prix_vente: string; user_name: string | null }
const EMPTY: Item = { code: '', trade_code: '', family: '', designation: '', description: '', observations: '', unit_code: 'u', pricing_method: 'marge', site_costs_pct: '', overhead_pct: '', margin_pct: '', coefficient: '', target_price: '', public_price_ht: '', source: '', reliability: 'a_valider', price_date: new Date().toISOString().slice(0, 10), zone: 'Île-de-France', components: [] };
const blankComp = (kind: ComponentKind): Comp => ({ kind, designation: '', unit_code: kind === 'main_oeuvre' ? 'h' : null, quantity: '1', waste_pct: '0', unit_cost: null, supplier_id: null, supplier_ref: '' });
const REASONS: Record<string, string> = { creation: 'Création', modification: 'Modification', import: 'Import', masse: 'Modif. en masse', parametres: 'Paramètres par défaut' };
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export default function PriceEditor() {
  const { id } = useParams();
  const isNew = id === 'nouveau';
  const nav = useNavigate();
  const { can } = useSession();
  const cost = can('prices.cost.read');
  const ro = !(can('prices.write') && cost);
  const [it, setIt] = useState<Item>(EMPTY);
  const [hist, setHist] = useState<Hist[]>([]);
  const [readonlyView, setReadonlyView] = useState<Record<string, unknown> | null>(null);
  const [refs, setRefs] = useState<Refs | null>(null);
  const [def, setDef] = useState({ hourly: '45', site: '0', overhead: '0', margin: '20', minMargin: '10' });
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [sim, setSim] = useState('');
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    api.get<Refs>('/api/refs').then(setRefs);
    if (cost) {
      api.get<Record<string, string>>('/api/settings').then((x) => setDef({ hourly: x.default_hourly_rate, site: x.default_site_costs_pct, overhead: x.default_overhead_pct, margin: x.default_margin_pct, minMargin: x.min_margin_alert_pct })).catch(() => {});
      api.get<typeof suppliers>('/api/suppliers').then(setSuppliers).catch(() => {});
    }
    if (!isNew) api.get<Record<string, unknown>>(`/api/prices/${id}`).then((x) => {
      setReadonlyView(x);
      setIt({ ...(Object.fromEntries(Object.keys(EMPTY).map((k) => [k, s(x[k])])) as unknown as Item),
        pricing_method: x.pricing_method as Item['pricing_method'],
        components: ((x.components as Comp[]) ?? []).map((c) => ({ ...c, quantity: s(c.quantity), waste_pct: s(c.waste_pct), unit_cost: c.unit_cost === null || c.unit_cost === undefined ? null : s(c.unit_cost) })) });
      setHist((x.history as Hist[]) ?? []);
      setDirty(false);
    });
  }, [id]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const params = (over: Partial<Item> = {}) => {
    const x = { ...it, ...over };
    return { method: x.pricing_method, site_costs_pct: x.site_costs_pct || def.site, overhead_pct: x.overhead_pct || def.overhead, margin_pct: x.margin_pct || def.margin,
      coefficient: x.coefficient || null, target_price: x.target_price || null, default_hourly_rate: def.hourly, min_margin_pct: def.minMargin };
  };
  // Calcul en direct, avec le même moteur que le serveur
  const calc = useMemo<{ r?: PricingResult; err?: string }>(() => {
    try { return { r: computePrice(it.components, params()) }; } catch (e) { return { err: (e as Error).message }; }
  }, [it, def]);
  const simCalc = useMemo<{ r?: PricingResult; err?: string } | null>(() => {
    if (!sim) return null;
    try { return { r: computePrice(it.components, params({ pricing_method: 'prix_cible', target_price: sim })) }; } catch (e) { return { err: (e as Error).message }; }
  }, [sim, it, def]);

  if (!cost && readonlyView) return <ReadOnly v={readonlyView} />;
  if (!cost) return <p className="muted">Chargement…</p>;

  const set = (patch: Partial<Item>) => { setIt({ ...it, ...patch }); setDirty(true); };
  const setC = (i: number, patch: Partial<Comp>) => set({ components: it.components.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const move = (i: number, d: number) => { const c = [...it.components]; const [x] = c.splice(i, 1); c.splice(i + d, 0, x); set({ components: c }); };
  const save = async (e: FormEvent) => {
    e.preventDefault(); setErrs({});
    const body = { ...it, components: it.components.map((c) => ({ ...c, unit_cost: c.unit_cost === '' ? null : c.unit_cost })) };
    try {
      const r = isNew ? await api.post<{ id: string }>('/api/prices', body) : await api.put<{ id: string }>(`/api/prices/${id}`, body);
      toast.ok('Ouvrage enregistré.'); setDirty(false);
      if (isNew) nav(`/bibliotheque/${r.id}`, { replace: true }); else api.get<{ history: Hist[] }>(`/api/prices/${id}`).then((x) => setHist(x.history ?? []));
    } catch (err) { setErrs(fieldErrors(err)); toast.err(errorText(err)); }
  };
  const duplicate = async () => {
    try { const r = await api.post<{ id: string; code: string }>(`/api/prices/${id}/duplicate`); toast.ok(`Copie créée : ${r.code}`); nav(`/bibliotheque/${r.id}`); } catch (err) { toast.err(errorText(err)); }
  };
  const r = calc.r;
  const ph = (v: string) => `défaut ${fmtNum(v, 3)}`;

  return (
    <>
      <PageHeader title={isNew ? 'Nouvel ouvrage' : `${it.code} — ${it.designation}`} actions={<>
        <Link className="btn ghost" to="/bibliotheque">‹ Bibliothèque</Link>
        {!isNew && !ro && <button className="btn ghost" onClick={duplicate}>Dupliquer</button>}
      </>} />
      <form onSubmit={save} className="editor-grid">
        <div>
          <section className="card">
            <h2>Identification</h2>
            <div className="form-grid">
              <Field label="Code *" error={errs.code}><input value={it.code} disabled={ro} onChange={(e) => set({ code: e.target.value.toUpperCase() })} placeholder="ex. CARR-FAI-01" /></Field>
              <Field label="Corps d'état *" error={errs.trade_code}><select value={it.trade_code} disabled={ro} onChange={(e) => set({ trade_code: e.target.value })}><option value="">—</option>{refs?.trades.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
              <Field label="Famille"><input value={it.family} disabled={ro} onChange={(e) => set({ family: e.target.value })} /></Field>
              <Field label="Unité *" error={errs.unit_code}><select value={it.unit_code} disabled={ro} onChange={(e) => set({ unit_code: e.target.value })}>{refs?.units.map((u) => <option key={u.code} value={u.code}>{u.code} — {u.label}</option>)}</select></Field>
              <Field label="Désignation *" error={errs.designation} wide><input value={it.designation} disabled={ro} onChange={(e) => set({ designation: e.target.value })} /></Field>
              <Field label="Description technique (reprise dans les devis)" wide><textarea rows={3} value={it.description} disabled={ro} onChange={(e) => set({ description: e.target.value })} /></Field>
              <Field label="Observations / conditions d'application" wide><textarea rows={2} value={it.observations} disabled={ro} onChange={(e) => set({ observations: e.target.value })} /></Field>
            </div>
          </section>

          <section className="card">
            <h2>Composition pour 1 {it.unit_code}</h2>
            <div className="table-wrap"><table className="table comp-table"><thead><tr><th>Type</th><th>Désignation</th><th>Unité</th><th className="num">Qté</th><th className="num">Perte %</th><th className="num">PU HT</th><th>Fournisseur / réf.</th><th className="num">Coût</th><th></th></tr></thead><tbody>
              {it.components.map((c, i) => <tr key={i}>
                <td><select value={c.kind} disabled={ro} onChange={(e) => setC(i, { kind: e.target.value as ComponentKind })}>{COMPONENT_KINDS.map((k) => <option key={k} value={k}>{COMPONENT_LABELS[k]}</option>)}</select></td>
                <td><input value={c.designation} disabled={ro} onChange={(e) => setC(i, { designation: e.target.value })} /></td>
                <td><select value={c.unit_code ?? ''} disabled={ro} onChange={(e) => setC(i, { unit_code: e.target.value || null })}><option value="">—</option>{refs?.units.map((u) => <option key={u.code} value={u.code}>{u.code}</option>)}</select></td>
                <td><input className="num" inputMode="decimal" value={c.quantity} disabled={ro} onChange={(e) => setC(i, { quantity: e.target.value })} /></td>
                <td><input className="num" inputMode="decimal" value={c.waste_pct} disabled={ro} onChange={(e) => setC(i, { waste_pct: e.target.value })} /></td>
                <td><input className="num" inputMode="decimal" value={c.unit_cost ?? ''} disabled={ro} placeholder={c.kind === 'main_oeuvre' ? `${fmtNum(def.hourly)} €/h` : 'à saisir'} onChange={(e) => setC(i, { unit_cost: e.target.value === '' ? null : e.target.value })} /></td>
                <td><select value={c.supplier_id ?? ''} disabled={ro} onChange={(e) => setC(i, { supplier_id: e.target.value || null })}><option value="">—</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                  <input placeholder="réf." value={c.supplier_ref} disabled={ro} onChange={(e) => setC(i, { supplier_ref: e.target.value })} /></td>
                <td className="num">{r ? fmtEur(r.components[i]) : '—'}</td>
                <td className="row-actions">{!ro && <>
                  <button type="button" className="btn ghost small" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Monter">↑</button>
                  <button type="button" className="btn ghost small" onClick={() => set({ components: it.components.filter((_, j) => j !== i) })} aria-label="Supprimer">✕</button></>}</td>
              </tr>)}
              {it.components.length === 0 && <tr><td colSpan={9} className="empty">Aucun composant : ajoutez les matériaux, la main-d'œuvre, le matériel…</td></tr>}
            </tbody></table></div>
            {!ro && <div className="actions" style={{ marginTop: 10 }}>{COMPONENT_KINDS.map((k) => <button type="button" key={k} className="btn small" onClick={() => set({ components: [...it.components, blankComp(k)] })}>+ {COMPONENT_LABELS[k]}</button>)}
              <AddSupplier onAdded={(x) => setSuppliers([...suppliers, x].sort((a, b) => a.name.localeCompare(b.name)))} /></div>}
          </section>

          <section className="card">
            <h2>Traçabilité du prix</h2>
            <div className="form-grid">
              <Field label="Fiabilité"><select value={it.reliability} disabled={ro} onChange={(e) => set({ reliability: e.target.value })}>{Object.entries(RELIABILITY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              <Field label="Date du prix" error={errs.price_date}><input type="date" value={it.price_date} disabled={ro} onChange={(e) => set({ price_date: e.target.value })} /></Field>
              <Field label="Zone géographique"><input value={it.zone} disabled={ro} onChange={(e) => set({ zone: e.target.value })} /></Field>
              <Field label="Source" hint="ex. devis fournisseur n°…, tarif 2026, relevé chantier"><input value={it.source} disabled={ro} onChange={(e) => set({ source: e.target.value })} /></Field>
            </div>
          </section>

          {hist.length > 0 && <section className="card">
            <h2>Historique des prix</h2>
            <div className="table-wrap"><table className="table compact"><thead><tr><th>Date</th><th>Origine</th><th>Par</th><th className="num">Déboursé</th><th className="num">Revient</th><th className="num">Vente HT</th></tr></thead><tbody>
              {hist.map((h, i) => <tr key={i}><td>{fmtDateTime(h.at)}</td><td>{REASONS[h.reason] ?? h.reason}</td><td>{h.user_name ?? '—'}</td>
                <td className="num">{fmtEur(h.debourse_sec)}</td><td className="num">{fmtEur(h.prix_revient)}</td><td className="num">{fmtEur(h.prix_vente)}</td></tr>)}
            </tbody></table></div>
          </section>}
        </div>

        <aside className="calc-panel">
          <section className="card sticky">
            <h2>Calcul du prix</h2>
            <Field label="Méthode">
              <select value={it.pricing_method} disabled={ro} onChange={(e) => set({ pricing_method: e.target.value as Item['pricing_method'] })}>
                <option value="marge">Déboursé + frais + marge (taux de marque)</option>
                <option value="coefficient">Coefficient multiplicateur sur déboursé sec</option>
                <option value="prix_cible">Prix de vente imposé</option>
              </select>
            </Field>
            <div className="form-grid two">
              <Field label="Frais de chantier %" error={errs.site_costs_pct}><input inputMode="decimal" value={it.site_costs_pct} placeholder={ph(def.site)} disabled={ro} onChange={(e) => set({ site_costs_pct: e.target.value })} /></Field>
              <Field label="Frais généraux %" error={errs.overhead_pct}><input inputMode="decimal" value={it.overhead_pct} placeholder={ph(def.overhead)} disabled={ro} onChange={(e) => set({ overhead_pct: e.target.value })} /></Field>
              {it.pricing_method === 'marge' && <Field label="Marge % du prix de vente" error={errs.margin_pct}><input inputMode="decimal" value={it.margin_pct} placeholder={ph(def.margin)} disabled={ro} onChange={(e) => set({ margin_pct: e.target.value })} /></Field>}
              {it.pricing_method === 'coefficient' && <Field label="Coefficient K" error={errs.coefficient}><input inputMode="decimal" value={it.coefficient} placeholder="ex. 1,45" disabled={ro} onChange={(e) => set({ coefficient: e.target.value })} /></Field>}
              {it.pricing_method === 'prix_cible' && <Field label="Prix de vente HT" error={errs.target_price}><input inputMode="decimal" value={it.target_price} disabled={ro} onChange={(e) => set({ target_price: e.target.value })} /></Field>}
              <Field label="Prix marché public HT" hint="vide = prix standard"><input inputMode="decimal" value={it.public_price_ht} disabled={ro} onChange={(e) => set({ public_price_ht: e.target.value })} /></Field>
            </div>
            {calc.err && <p className="alert err">{calc.err}</p>}
            {r && <>
              <table className="calc-table"><tbody>
                {COMPONENT_KINDS.filter((k) => r.by_kind[k] !== '0.00').map((k) => <tr key={k}><td>{COMPONENT_LABELS[k]}</td><td>{fmtEur(r.by_kind[k])}</td></tr>)}
                <tr className="sub"><td>Déboursé sec</td><td>{fmtEur(r.debourse_sec)}</td></tr>
                <tr><td>Frais de chantier</td><td>{fmtEur(r.frais_chantier)}</td></tr>
                <tr><td>Frais généraux</td><td>{fmtEur(r.frais_generaux)}</td></tr>
                <tr className="sub"><td>Prix de revient</td><td>{fmtEur(r.prix_revient)}</td></tr>
                <tr><td>Marge brute</td><td className={Number(r.marge_brute) < 0 ? 'text-err' : ''}>{fmtEur(r.marge_brute)}</td></tr>
                <tr className="total"><td>Prix de vente HT / {it.unit_code}</td><td>{fmtEur(r.prix_vente_ht)}</td></tr>
                <tr><td>Taux de marque <span className="muted small">(marge / PV)</span></td><td>{fmtPct(r.taux_marque_pct)}</td></tr>
                <tr><td>Taux de majoration <span className="muted small">(marge / PR)</span></td><td>{fmtPct(r.taux_majoration_pct)}</td></tr>
                <tr><td>Coefficient sur déboursé</td><td>{r.coefficient ? fmtNum(r.coefficient) : '—'}</td></tr>
              </tbody></table>
              {r.alerts.map((a) => <p key={a.code} className={'alert ' + (a.code === 'vente_a_perte' ? 'err' : 'warn')}>{a.message}</p>)}
            </>}
            <div className="simulator">
              <Field label="Simuler un autre prix de vente HT" hint="Sans enregistrer : effet immédiat sur la marge"><input inputMode="decimal" value={sim} placeholder="ex. 85" onChange={(e) => setSim(e.target.value)} /></Field>
              {simCalc?.err && <p className="text-err small">{simCalc.err}</p>}
              {simCalc?.r && <p className={Number(simCalc.r.marge_brute) < 0 ? 'text-err' : ''}>Marge {fmtEur(simCalc.r.marge_brute)} · marque {fmtPct(simCalc.r.taux_marque_pct)} · majoration {fmtPct(simCalc.r.taux_majoration_pct)}</p>}
            </div>
            {!ro && <button className="btn primary block">{isNew ? 'Créer l\'ouvrage' : 'Enregistrer'}</button>}
            <p className="muted small">Les devis déjà établis conservent leurs prix : une modification ici ne s'applique qu'aux futurs chiffrages.</p>
          </section>
        </aside>
      </form>
    </>
  );
}

function AddSupplier({ onAdded }: { onAdded: (s: { id: string; name: string }) => void }) {
  const add = async () => {
    const name = prompt('Nom du fournisseur :');
    if (!name) return;
    try { onAdded(await api.post('/api/suppliers', { name })); toast.ok('Fournisseur ajouté.'); } catch (e) { toast.err(errorText(e)); }
  };
  return <button type="button" className="btn ghost small" onClick={add}>+ Fournisseur</button>;
}

/** Vue sans les coûts (conducteur, consultation). */
function ReadOnly({ v }: { v: Record<string, unknown> }) {
  return (
    <>
      <PageHeader title={`${v.code} — ${v.designation}`} actions={<Link className="btn ghost" to="/bibliotheque">‹ Bibliothèque</Link>} />
      <section className="card">
        <p><strong>{v.trade_label as string}</strong>{v.family ? ` · ${v.family}` : ''}</p>
        <p className="big">{fmtEur(v.calc_prix_vente as string)} HT / {v.unit_code as string}</p>
        {v.description ? <p style={{ whiteSpace: 'pre-wrap' }}>{v.description as string}</p> : null}
        {v.observations ? <p className="muted">{v.observations as string}</p> : null}
        <h2>Composition</h2>
        <ul>{(v.components as { kind: ComponentKind; designation: string; quantity: string; unit_code: string | null }[]).map((c, i) => <li key={i}>{COMPONENT_LABELS[c.kind]} — {c.designation} : {fmtNum(c.quantity)} {c.unit_code ?? ''}</li>)}</ul>
      </section>
    </>
  );
}
