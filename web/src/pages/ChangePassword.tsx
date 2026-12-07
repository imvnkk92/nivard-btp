import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useSession } from '../session';
import { errorText, toast } from '../ui';

export default function ChangePassword({ forced }: { forced?: boolean }) {
  const { refresh } = useSession();
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError('');
    if (f.next !== f.confirm) return setError('Les deux nouveaux mots de passe ne correspondent pas.');
    try { await api.post('/api/auth/change-password', { current: f.current, next: f.next }); toast.ok('Mot de passe modifié.'); setF({ current: '', next: '', confirm: '' }); await refresh(); }
    catch (err) { setError(errorText(err)); }
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="card narrow" onSubmit={submit}>
      <h2>{forced ? 'Choisissez votre mot de passe' : 'Changer mon mot de passe'}</h2>
      {forced && <p className="muted">Votre mot de passe est provisoire : remplacez-le avant de continuer.</p>}
      <label className="field"><span className="field-label">Mot de passe actuel</span><input type="password" autoComplete="current-password" required value={f.current} onChange={set('current')} /></label>
      <label className="field"><span className="field-label">Nouveau mot de passe</span><input type="password" autoComplete="new-password" required value={f.next} onChange={set('next')} />
        <span className="field-hint">12 caractères minimum, avec 3 types parmi : minuscules, majuscules, chiffres, symboles.</span></label>
      <label className="field"><span className="field-label">Confirmation</span><input type="password" autoComplete="new-password" required value={f.confirm} onChange={set('confirm')} /></label>
      {error && <p className="alert err">{error}</p>}
      <button className="btn primary">Enregistrer</button>
    </form>
  );
}
