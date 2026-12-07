import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate } from '../api';
import { useSession } from '../session';
import { PageHeader } from '../ui';
import Dashboard from './Dashboard';

type S = Record<string, string | null>;
interface Reminder { id: string; body: string; due_date: string; client_id: string; client_name: string; overdue: boolean }


export default function Home() {
  const { user, can } = useSession();
  const [s, setS] = useState<S | null>(null);
  const [rem, setRem] = useState<Reminder[] | null>(null);
  useEffect(() => { if (can('clients.read')) api.get<Reminder[]>('/api/clients/reminders?days=7').then(setRem).catch(() => {}); }, [can]);
  useEffect(() => { if (can('settings.read')) api.get<S>('/api/settings').then(setS).catch(() => {}); }, [can]);
  const checks = s ? [
    ['Raison sociale', !!s.legal_name], ['SIRET', !!s.siret], ['Adresse', !!(s.address_line1 && s.city)],
    ['Logo', !!s.logo_file_id], ['IBAN / RIB', !!s.iban], ['Assurance décennale', !!(s.insurer_name && s.insurance_policy)],
    ['N° TVA intracommunautaire', !!s.vat_number],
  ] as [string, boolean][] : [];
  const missing = checks.filter(([, ok]) => !ok);
  return (
    <>
      <PageHeader title={`Bonjour ${user!.full_name.split(' ')[0]}`} sub="Indicateurs calculés sur vos données réelles." />
      <Dashboard />
      {rem && <section className="card">
        <h2>Relances à faire (7 prochains jours)</h2>
        {rem.length === 0 ? <p className="muted">Aucune relance prévue.</p> : <ul className="reminders">{rem.map((r) => <li key={r.id} className={r.overdue ? 'overdue' : ''}>
          <span className={'badge ' + (r.overdue ? 'red' : 'grey')}>{fmtDate(r.due_date)}</span> <Link to={`/clients/${r.client_id}`}>{r.client_name}</Link> — {r.body}</li>)}</ul>}
      </section>}
      <div className="grid2">
        {s && missing.length > 0 && (
          <section className="card">
            <h2>Configuration de l'entreprise</h2>
            {missing.length === 0 ? <p className="alert ok">Toutes les informations nécessaires aux devis et factures sont renseignées.</p> : (
              <>
                <p className="muted">À compléter avant d'éditer devis et factures :</p>
                <ul className="checklist">{checks.map(([l, ok]) => <li key={l} className={ok ? 'ok' : 'ko'}>{ok ? '✓' : '○'} {l}</li>)}</ul>
                {can('settings.write') && <Link className="btn primary" to="/parametres">Compléter les paramètres</Link>}
              </>
            )}
          </section>
        )}

      </div>
    </>
  );
}
