import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useSession } from '../session';
import { errorText } from '../ui';

export default function Login() {
  const { refresh } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try { await api.post('/api/auth/login', { email, password }); await refresh(); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };
  return (
    <div className="center">
      <form className="card login" onSubmit={submit}>
        <div className="brand big"><span className="brand-mark">N</span><div><strong>NIVARD</strong><small>BTP Gestion</small></div></div>
        <label className="field"><span className="field-label">E-mail</span>
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
        <label className="field"><span className="field-label">Mot de passe</span>
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <p className="alert err">{error}</p>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Connexion…' : 'Se connecter'}</button>
      </form>
    </div>
  );
}
