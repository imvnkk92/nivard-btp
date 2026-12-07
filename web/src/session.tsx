import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';

export interface User { id: string; email: string; full_name: string; role: string; must_change_pwd: boolean }
interface Session { user: User | null; perms: Set<string>; loading: boolean; refresh: () => Promise<void>; can: (p: string) => boolean }

const Ctx = createContext<Session>(null as unknown as Session);
export const useSession = () => useContext(Ctx);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [perms, setPerms] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ user: User; permissions: string[] }>('/api/auth/me');
      setUser(r.user); setPerms(new Set(r.permissions));
    } catch { setUser(null); setPerms(new Set()); }
    setLoading(false);
  }, []);
  useEffect(() => {
    refresh();
    const onUnauth = () => { setUser(null); setPerms(new Set()); };
    window.addEventListener('nivard:unauthorized', onUnauth);
    window.addEventListener('nivard:must-change', refresh);
    return () => { window.removeEventListener('nivard:unauthorized', onUnauth); window.removeEventListener('nivard:must-change', refresh); };
  }, [refresh]);
  return <Ctx.Provider value={{ user, perms, loading, refresh, can: (p) => perms.has(p) }}>{children}</Ctx.Provider>;
}
