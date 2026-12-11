import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { Button, Field, Spinner } from '../components/ui';
import { ApiError, http } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errorMessage } from '../lib/format';
import { Logo } from './AppLayout';

const loginSchema = z.object({
  email: z.string().trim().min(1, 'validation.required').email('validation.email'),
  password: z.string().min(1, 'validation.required'),
});

const registerSchema = z
  .object({
    name: z.string().trim().min(1, 'validation.required').max(80, 'validation.tooLong'),
    email: z.string().trim().min(1, 'validation.required').email('validation.email'),
    password: z.string().min(8, 'validation.min8').max(128, 'validation.tooLong'),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'auth.passwordsMismatch' });

function AuthShell({ title, children, footer }: { title: string; children: React.ReactNode; footer: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-b from-indigo-50 to-slate-50">
      <div className="flex items-center justify-between px-4 py-4 sm:px-8">
        <Logo />
        <LanguageSwitch />
      </div>
      <div className="flex flex-1 items-start justify-center px-4 pt-6 sm:pt-16">
        <div className="w-full max-w-sm">
          <p className="mb-6 text-center text-sm text-slate-600">{t('auth.tagline')}</p>
          <div className="card-surface p-6">
            <h1 className="mb-5 text-xl font-semibold">{title}</h1>
            {children}
          </div>
          <p className="mt-4 text-center text-sm text-slate-600">{footer}</p>
        </div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const { login } = useAuth();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });
  const onSubmit = handleSubmit(async (v) => {
    setError(null);
    try {
      await login(v.email, v.password);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ACCOUNT_LOCKED') {
        setError(t('errors.ACCOUNT_LOCKED_FOR', { minutes: Math.max(1, Math.ceil(Number(e.details.retryAfter ?? 60) / 60)) }));
      } else setError(errorMessage(e));
    }
  });
  const next = params.get('next');
  return (
    <AuthShell
      title={t('auth.loginTitle')}
      footer={
        <>
          {t('auth.noAccount')}{' '}
          <Link className="font-medium text-indigo-600 hover:underline" to={`/register${next ? `?next=${encodeURIComponent(next)}` : ''}`}>
            {t('auth.register')}
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field label={t('auth.email')} htmlFor="email" error={formState.errors.email?.message}>
          <input id="email" type="email" autoComplete="email" className="input" {...register('email')} />
        </Field>
        <Field label={t('auth.password')} htmlFor="password" error={formState.errors.password?.message}>
          <input id="password" type="password" autoComplete="current-password" className="input" {...register('password')} />
        </Field>
        <p className="-mt-2 text-right text-sm">
          <Link className="text-indigo-600 hover:underline" to="/forgot-password">
            {t('recovery.forgotLink')}
          </Link>
        </p>
        {error && <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>
          {t('auth.login')}
        </Button>
      </form>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { t } = useTranslation();
  const { register: signUp } = useAuth();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof registerSchema>>({ resolver: zodResolver(registerSchema) });
  const onSubmit = handleSubmit(async (v) => {
    setError(null);
    try {
      await signUp({ name: v.name, email: v.email, password: v.password });
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  const next = params.get('next');
  return (
    <AuthShell
      title={t('auth.registerTitle')}
      footer={
        <>
          {t('auth.haveAccount')}{' '}
          <Link className="font-medium text-indigo-600 hover:underline" to={`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`}>
            {t('auth.login')}
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field label={t('auth.name')} htmlFor="name" error={formState.errors.name?.message}>
          <input id="name" autoComplete="name" className="input" {...register('name')} />
        </Field>
        <Field label={t('auth.email')} htmlFor="email" error={formState.errors.email?.message}>
          <input id="email" type="email" autoComplete="email" className="input" {...register('email')} />
        </Field>
        <Field label={t('auth.password')} htmlFor="password" error={formState.errors.password?.message} hint={t('auth.passwordHint')}>
          <input id="password" type="password" autoComplete="new-password" className="input" {...register('password')} />
        </Field>
        <Field label={t('auth.confirmPassword')} htmlFor="confirm" error={formState.errors.confirm?.message}>
          <input id="confirm" type="password" autoComplete="new-password" className="input" {...register('confirm')} />
        </Field>
        {error && <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>
          {t('auth.register')}
        </Button>
      </form>
    </AuthShell>
  );
}

const forgotSchema = z.object({ email: z.string().trim().min(1, 'validation.required').email('validation.email') });

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof forgotSchema>>({ resolver: zodResolver(forgotSchema) });
  const onSubmit = handleSubmit(async (v) => {
    setError(null);
    try {
      await http.post('/auth/forgot-password', { email: v.email });
      setSent(v.email);
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  return (
    <AuthShell title={t('recovery.forgotTitle')} footer={<BackToLogin />}>
      {sent ? (
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {t('recovery.sent', { email: sent })}
        </p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <p className="text-sm text-slate-600">{t('recovery.forgotHint')}</p>
          <Field label={t('auth.email')} htmlFor="email" error={formState.errors.email?.message}>
            <input id="email" type="email" autoComplete="email" className="input" {...register('email')} />
          </Field>
          {error && <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
          <Button type="submit" className="w-full" loading={formState.isSubmitting}>
            {t('recovery.sendLink')}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

const resetSchema = z
  .object({
    password: z.string().min(8, 'validation.min8').max(128, 'validation.tooLong'),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'auth.passwordsMismatch' });

/** Reads `?token=` once and removes it from the address bar so it does not linger in history. */
function useLinkToken() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  useEffect(() => {
    if (token) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [token]);
  return token;
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const token = useLinkToken();
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof resetSchema>>({ resolver: zodResolver(resetSchema) });
  const onSubmit = handleSubmit(async (v) => {
    setError(null);
    try {
      await http.post('/auth/reset-password', { token, newPassword: v.password });
      setDone(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  return (
    <AuthShell title={t('recovery.resetTitle')} footer={<BackToLogin />}>
      {done ? (
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {t('recovery.resetDone')}
        </p>
      ) : !token ? (
        <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {t('errors.INVALID_OR_EXPIRED_TOKEN')}
        </p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <Field label={t('account.newPassword')} htmlFor="password" error={formState.errors.password?.message} hint={t('auth.passwordHint')}>
            <input id="password" type="password" autoComplete="new-password" className="input" {...register('password')} />
          </Field>
          <Field label={t('auth.confirmPassword')} htmlFor="confirm" error={formState.errors.confirm?.message}>
            <input id="confirm" type="password" autoComplete="new-password" className="input" {...register('confirm')} />
          </Field>
          {error && <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
          <Button type="submit" className="w-full" loading={formState.isSubmitting}>
            {t('recovery.setPassword')}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function VerifyEmailPage() {
  const { t } = useTranslation();
  const token = useLinkToken();
  const { status, reloadUser } = useAuth();
  const [state, setState] = useState<'pending' | 'ok' | 'error'>(token ? 'pending' : 'error');
  const started = useRef(false);
  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    http.post('/auth/verify-email', { token }).then(
      () => setState('ok'),
      () => setState('error'),
    );
  }, [token]);
  useEffect(() => {
    if (state === 'ok' && status === 'authenticated') void reloadUser().catch(() => undefined);
  }, [state, status, reloadUser]);
  return (
    <AuthShell title={t('verify.title')} footer={<Link className="font-medium text-indigo-600 hover:underline" to="/">{t('verify.continue')}</Link>}>
      {state === 'pending' ? (
        <Spinner />
      ) : state === 'ok' ? (
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {t('verify.done')}
        </p>
      ) : (
        <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {t('verify.failed')}
        </p>
      )}
    </AuthShell>
  );
}

function BackToLogin() {
  const { t } = useTranslation();
  return (
    <Link className="font-medium text-indigo-600 hover:underline" to="/login">
      {t('recovery.backToLogin')}
    </Link>
  );
}
