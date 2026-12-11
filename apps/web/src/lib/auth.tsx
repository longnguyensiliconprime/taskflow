import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { i18n, setLanguage } from '../i18n';
import { http, refreshSession, session } from './api';
import type { AuthResponse, Locale, User } from './types';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  user: User | null;
  status: Status;
  login: (email: string, password: string) => Promise<void>;
  register: (data: { email: string; name: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  updateUser: (u: User) => void;
  reloadUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const qc = useQueryClient();

  const accept = useCallback((r: AuthResponse) => {
    session.set(r.accessToken);
    setUser(r.user);
    setStatus('authenticated');
  }, []);

  useEffect(() => {
    session.onAuthLost(() => {
      setUser(null);
      setStatus('anonymous');
      qc.clear();
    });
    refreshSession()
      .then(accept)
      .catch(() => setStatus('anonymous'));
  }, [accept, qc]);

  useEffect(() => {
    if (user && user.locale !== i18n.language) setLanguage(user.locale);
  }, [user]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      status,
      login: async (email, password) => accept(await http.post<AuthResponse>('/auth/login', { email, password })),
      register: async (data) =>
        accept(await http.post<AuthResponse>('/auth/register', { ...data, locale: i18n.language as Locale })),
      logout: async () => {
        await http.post('/auth/logout').catch(() => undefined);
        session.clear();
        qc.clear();
        setUser(null);
        setStatus('anonymous');
      },
      updateUser: setUser,
      reloadUser: async () => setUser(await http.get<User>('/me')),
    }),
    [user, status, accept, qc],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
