import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { Spinner } from './components/ui';
import { useAuth } from './lib/auth';
import { AppLayout } from './pages/AppLayout';
import { AccountPage } from './pages/AccountPage';
import { AuditPage } from './pages/AuditPage';
import { ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage, VerifyEmailPage } from './pages/AuthPages';
import { BoardPage } from './pages/BoardPage';
import { BoardsPage } from './pages/BoardsPage';
import { InvitePage } from './pages/InvitePage';
import { MembersPage } from './pages/MembersPage';
import { NotFound } from './pages/NotFound';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspaceLayout } from './pages/WorkspaceLayout';
import { WebhooksPage } from './pages/WebhooksPage';
import { WorkspacesPage } from './pages/WorkspacesPage';

/** Only allow same-app relative redirects after login. */
export const safeNext = (next: string | null) => (next && next.startsWith('/') && !next.startsWith('//') ? next : '/');

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Spinner className="min-h-screen" />;
  if (status === 'anonymous') return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return children;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const [params] = useSearchParams();
  if (status === 'loading') return <Spinner className="min-h-screen" />;
  if (status === 'authenticated') return <Navigate to={safeNext(params.get('next'))} replace />;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
      <Route path="/register" element={<PublicOnly><RegisterPage /></PublicOnly>} />
      <Route path="/forgot-password" element={<PublicOnly><ForgotPasswordPage /></PublicOnly>} />
      {/* Reachable signed in or out: the link comes from an email. */}
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
        <Route index element={<WorkspacesPage />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="invite/:token" element={<InvitePage />} />
        <Route path="w/:wsId" element={<WorkspaceLayout />}>
          <Route index element={<BoardsPage />} />
          <Route path="members" element={<MembersPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="webhooks" element={<WebhooksPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route path="w/:wsId/b/:boardId" element={<BoardPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
