import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { Button, Field } from '../components/ui';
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
      setError(errorMessage(e));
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
