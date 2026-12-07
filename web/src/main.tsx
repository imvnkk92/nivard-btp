import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider, useSession } from './session';
import { Toasts } from './ui';
import { api } from './api';
import Login from './pages/Login';
import ChangePassword from './pages/ChangePassword';
import Home from './pages/Home';
import Settings from './pages/Settings';
import Users from './pages/Users';
import Audit from './pages/Audit';
import Clients from './pages/Clients';
import ClientDetail from './pages/ClientDetail';
import Prices from './pages/Prices';
import PriceEditor from './pages/PriceEditor';
import Quotes from './pages/Quotes';
import QuoteEditor from './pages/QuoteEditor';
import Sites from './pages/Sites';
import SiteDetail from './pages/SiteDetail';
import Timesheets from './pages/Timesheets';
import Purchases, { PurchaseOrder } from './pages/Purchases';
import Comparator from './pages/Comparator';
import Invoices, { InvoiceDetail } from './pages/Invoices';
import Tenders, { TenderDetail } from './pages/Tenders';
import DpgfDetail from './pages/Dpgf';
import './styles.css';

const ROLE_LABELS: Record<string, string> = { admin: 'Administrateur', direction: 'Direction', administratif: 'Administratif', conducteur: 'Conducteur de travaux', consultation: 'Consultation' };

const MENU: { to: string; label: string; perm?: string }[] = [
  { to: '/', label: 'Tableau de bord' },
  { to: '/clients', label: 'Clients', perm: 'clients.read' },
  { to: '/devis', label: 'Devis', perm: 'quotes.read' },
  { to: '/chantiers', label: 'Chantiers', perm: 'sites.read' },
  { to: '/heures', label: 'Heures', perm: 'timesheets.write' },
  { to: '/achats', label: 'Achats & fournisseurs', perm: 'purchases.read' },
  { to: '/comparateur', label: 'Comparateur de prix', perm: 'purchases.read' },
  { to: '/factures', label: 'Factures', perm: 'invoices.read' },
  { to: '/appels-offres', label: 'Appels d\'offres & DPGF', perm: 'tenders.read' },
  { to: '/bibliotheque', label: 'Bibliothèque de prix', perm: 'prices.read' },
];
const ADMIN_MENU = [
  { to: '/parametres', label: 'Paramètres', perm: 'settings.read' },
  { to: '/utilisateurs', label: 'Utilisateurs & droits', perm: 'users.manage' },
  { to: '/journal', label: 'Journal d\'audit', perm: 'audit.read' },
];

function Shell() {
  const { user, can, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const logout = async () => { await api.post('/api/auth/logout').catch(() => {}); await refresh(); };
  return (
    <div className={'shell' + (open ? ' menu-open' : '')}>
      <aside className="sidebar" onClick={() => setOpen(false)}>
        <div className="brand"><span className="brand-mark">N</span><div><strong>NIVARD</strong><small>BTP Gestion</small></div></div>
        <nav>
          {MENU.filter((m) => !m.perm || can(m.perm)).map((m) => <NavLink key={m.label} to={m.to} end={m.to === '/'} className="nav-item">{m.label}</NavLink>)}
          <div className="nav-sep">Administration</div>
          {ADMIN_MENU.filter((m) => can(m.perm)).map((m) => <NavLink key={m.to} to={m.to} className="nav-item">{m.label}</NavLink>)}
        </nav>
        <div className="sidebar-user">
          <div><strong>{user!.full_name}</strong><small>{ROLE_LABELS[user!.role]}</small></div>
          <button className="btn ghost small" onClick={logout}>Déconnexion</button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar"><button className="btn ghost" aria-label="Menu" onClick={() => setOpen(!open)}>☰</button><strong>NIVARD BTP Gestion</strong></div>
        <main className="content">
          <Routes>
            <Route path="/" element={<Home />} />
            {can('clients.read') && <Route path="/clients" element={<Clients />} />}
            {can('clients.read') && <Route path="/clients/:id" element={<ClientDetail />} />}
            {can('prices.read') && <Route path="/bibliotheque" element={<Prices />} />}
            {can('prices.read') && <Route path="/bibliotheque/:id" element={<PriceEditor />} />}
            {can('quotes.read') && <Route path="/devis" element={<Quotes />} />}
            {can('quotes.read') && <Route path="/devis/:id" element={<QuoteEditor />} />}
            {can('sites.read') && <Route path="/chantiers" element={<Sites />} />}
            {can('sites.read') && <Route path="/chantiers/:id" element={<SiteDetail />} />}
            {can('timesheets.write') && <Route path="/heures" element={<Timesheets />} />}
            {can('purchases.read') && <Route path="/achats" element={<Purchases />} />}
            {can('purchases.read') && <Route path="/achats/commandes/:id" element={<PurchaseOrder />} />}
            {can('purchases.read') && <Route path="/comparateur" element={<Comparator />} />}
            {can('invoices.read') && <Route path="/factures" element={<Invoices />} />}
            {can('invoices.read') && <Route path="/factures/:id" element={<InvoiceDetail />} />}
            {can('tenders.read') && <Route path="/appels-offres" element={<Tenders />} />}
            {can('tenders.read') && <Route path="/appels-offres/:id" element={<TenderDetail />} />}
            {can('tenders.read') && <Route path="/dpgf/:id" element={<DpgfDetail />} />}
            {can('settings.read') && <Route path="/parametres" element={<Settings />} />}
            {can('users.manage') && <Route path="/utilisateurs" element={<Users />} />}
            {can('audit.read') && <Route path="/journal" element={<Audit />} />}
            <Route path="/mon-compte" element={<ChangePassword />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function Root() {
  const { user, loading } = useSession();
  if (loading) return <div className="center muted">Chargement…</div>;
  if (!user) return <Login />;
  if (user.must_change_pwd) return <div className="center"><ChangePassword forced /></div>;
  return <Shell />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider><Root /><Toasts /></SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
