import { useEffect, useState, type FormEvent } from 'react';
import { api, fmtDateTime } from '../api';
import { useSession } from '../session';
import { Field, PageHeader, errorText, toast } from '../ui';

interface U { id: string; email: string; full_name: string; role: string; is_active: boolean; must_change_pwd: boolean; last_login_at: string | null; locked_until: string | null }
interface Matrix { roles: { code: string; label: string }[]; permissions: { code: string; label: string }[]; grants: { role: string; permission: string }[] }

export default function Users() {
  const { user: me } = useSession();
  const [users, setUsers] = useState<U[]>([]);
  const [m, setM] = useState<Matrix | null>(null);
  const [form, setForm] = useState({ email: '', full_name: '', role: 'administratif', password: '' });
  const [q, setQ] = useState('');
  const load = () => { api.get<U[]>('/api/users').then(setUsers); api.get<Matrix>('/api/users/permissions').then(setM); };
  useEffect(load, []);
  if (!m) return <p className="muted">Chargement…</p>;
  const roleLabel = (r: string) => m.roles.find((x) => x.code === r)?.label ?? r;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try { await api.post('/api/users', form); toast.ok('Utilisateur créé. Il devra changer son mot de passe à la première connexion.'); setForm({ ...form, email: '', full_name: '', password: '' }); load(); }
    catch (err) { toast.err(errorText(err)); }
  };
  const patch = async (id: string, body: object, msg: string) => {
    try { await api.patch(`/api/users/${id}`, body); toast.ok(msg); load(); } catch (err) { toast.err(errorText(err)); }
  };
  const resetPwd = (u: U) => {
    const pwd = prompt(`Mot de passe provisoire pour ${u.full_name} (12 caractères min., 3 types de caractères) :`);
    if (pwd) patch(u.id, { new_password: pwd, unlock: true }, 'Mot de passe réinitialisé. L\'utilisateur devra le changer.');
  };
  const has = (role: string, perm: string) => m.grants.some((g) => g.role === role && g.permission === perm);
  const togglePerm = (role: string, perm: string) => setM({ ...m, grants: has(role, perm) ? m.grants.filter((g) => !(g.role === role && g.permission === perm)) : [...m.grants, { role, permission: perm }] });
  const savePerms = async () => { try { await api.put('/api/users/permissions', { grants: m.grants }); toast.ok('Droits enregistrés.'); load(); } catch (err) { toast.err(errorText(err)); } };
  const shown = users.filter((u) => (u.full_name + u.email).toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <PageHeader title="Utilisateurs & droits" />
      <section className="card">
        <div className="card-head"><h2>Comptes ({users.length})</h2><input className="search" placeholder="Rechercher…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="table-wrap"><table className="table"><thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th><th>Dernière connexion</th><th>État</th><th></th></tr></thead><tbody>
          {shown.map((u) => <tr key={u.id} className={u.is_active ? '' : 'inactive'}>
            <td>{u.full_name}{u.id === me!.id && <span className="badge grey">vous</span>}</td><td>{u.email}</td>
            <td><select value={u.role} onChange={(e) => patch(u.id, { role: e.target.value }, 'Rôle modifié.')}>{m.roles.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}</select></td>
            <td>{fmtDateTime(u.last_login_at)}</td>
            <td>{!u.is_active ? <span className="badge grey">désactivé</span> : u.locked_until && new Date(u.locked_until) > new Date() ? <span className="badge red">verrouillé</span> : u.must_change_pwd ? <span className="badge orange">mdp provisoire</span> : <span className="badge green">actif</span>}</td>
            <td className="row-actions">
              <button className="btn ghost small" onClick={() => resetPwd(u)}>Réinitialiser mdp</button>
              {u.locked_until && <button className="btn ghost small" onClick={() => patch(u.id, { unlock: true }, 'Compte déverrouillé.')}>Déverrouiller</button>}
              {u.id !== me!.id && <button className="btn ghost small" onClick={() => patch(u.id, { is_active: !u.is_active }, u.is_active ? 'Compte désactivé.' : 'Compte réactivé.')}>{u.is_active ? 'Désactiver' : 'Réactiver'}</button>}
            </td></tr>)}
        </tbody></table></div>
      </section>
      <section className="card">
        <h2>Nouvel utilisateur</h2>
        <form className="form-grid" onSubmit={create}>
          <Field label="Nom complet"><input required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
          <Field label="E-mail"><input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Rôle"><select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{m.roles.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}</select></Field>
          <Field label="Mot de passe provisoire" hint="À changer à la 1re connexion"><input type="text" autoComplete="off" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <div><button className="btn primary">Créer le compte</button></div>
        </form>
      </section>
      <section className="card">
        <div className="card-head"><h2>Droits par rôle</h2><button className="btn primary" onClick={savePerms}>Enregistrer les droits</button></div>
        <p className="muted">L'administrateur conserve toujours tous les droits.</p>
        <div className="table-wrap"><table className="table matrix"><thead><tr><th>Fonctionnalité</th>{m.roles.map((r) => <th key={r.code}>{roleLabel(r.code)}</th>)}</tr></thead><tbody>
          {m.permissions.map((p) => <tr key={p.code}><td>{p.label}</td>{m.roles.map((r) => <td key={r.code} className="c">
            <input type="checkbox" aria-label={`${p.label} – ${r.label}`} checked={r.code === 'admin' || has(r.code, p.code)} disabled={r.code === 'admin'} onChange={() => togglePerm(r.code, p.code)} /></td>)}</tr>)}
        </tbody></table></div>
      </section>
    </>
  );
}
