import { useMutation } from '@tanstack/react-query';
import { LogOut, MailWarning, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useNavigate } from 'react-router-dom';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { Avatar, Button } from '../components/ui';
import { http } from '../lib/api';
import { useAuth } from '../lib/auth';
import { toast } from '../lib/toast';

export function Logo() {
  return (
    <Link to="/" className="flex items-center gap-2 font-semibold text-slate-900">
      <span className="flex h-7 w-7 items-end justify-center gap-0.5 rounded-md bg-indigo-600 p-1.5" aria-hidden>
        <span className="h-full w-1 rounded-sm bg-white" />
        <span className="h-2/3 w-1 rounded-sm bg-white" />
        <span className="h-4/5 w-1 rounded-sm bg-white" />
      </span>
      TaskFlow
    </Link>
  );
}

export function AppLayout() {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center justify-between gap-3 px-3 sm:px-6">
          <Logo />
          <div className="flex items-center gap-1 sm:gap-3">
            <LanguageSwitch />
            <Link
              to="/account"
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-100"
              aria-label={t('nav.account')}
            >
              {user ? <Avatar name={user.name} /> : <UserRound size={18} />}
              <span className="hidden max-w-40 truncate sm:inline">{user?.name}</span>
            </Link>
            <button
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              className="rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              aria-label={t('auth.logout')}
              title={t('auth.logout')}
            >
              <LogOut size={18} />
            </button>
          </div>
        </div>
      </header>
      {user && !user.emailVerified && <VerifyBanner email={user.email} />}
      <main className="flex-1">
        <Outlet />
      </main>
    </div>
  );
}

function VerifyBanner({ email }: { email: string }) {
  const { t } = useTranslation();
  const { reloadUser } = useAuth();
  const resend = useMutation({
    mutationFn: () => http.post('/me/verify-email/resend'),
    onSuccess: () => toast.success(t('verify.resent', { email })),
    onError: (e) => {
      // Someone may have verified in another tab; refresh instead of showing an error.
      if ((e as { code?: string }).code === 'ALREADY_VERIFIED') void reloadUser();
    },
  });
  return (
    <div role="status" data-testid="verify-banner" className="border-b border-amber-200 bg-amber-50">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm text-amber-900 sm:px-6">
        <MailWarning size={16} className="shrink-0" />
        <span className="flex-1">{t('verify.banner', { email })}</span>
        <Button size="sm" variant="secondary" loading={resend.isPending} onClick={() => resend.mutate()}>
          {t('verify.resend')}
        </Button>
      </div>
    </div>
  );
}
