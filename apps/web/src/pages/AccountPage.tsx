import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { Button, Field, Section } from '../components/ui';
import { http } from '../lib/api';
import { useAuth } from '../lib/auth';
import { describeUserAgent, formatDateTime, relativeTime } from '../lib/format';
import { qk } from '../lib/queries';
import { toast } from '../lib/toast';
import type { SecurityEvent, SessionInfo, User } from '../lib/types';

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'validation.required'),
    newPassword: z.string().min(8, 'validation.min8').max(128, 'validation.tooLong'),
    confirm: z.string(),
  })
  .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: 'auth.passwordsMismatch' });

export function AccountPage() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-3 py-6 sm:px-6 sm:py-10">
      <h1 className="text-2xl font-semibold">{t('account.title')}</h1>
      <ProfileSection />
      <PasswordSection />
      <SessionsSection />
      <SecuritySection />
    </div>
  );
}

function ProfileSection() {
  const { t } = useTranslation();
  const { user, updateUser } = useAuth();
  const [name, setName] = useState(user!.name);
  const save = useMutation({
    mutationFn: () => http.patch<User>('/me', { name }),
    onSuccess: (u) => {
      updateUser(u);
      toast.success(t('common.saved'));
    },
  });
  return (
    <Section title={t('account.profile')}>
      <p className="mb-3 text-sm text-slate-500">{user!.email}</p>
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <input className="input" aria-label={t('auth.name')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" loading={save.isPending} disabled={!name.trim() || name === user!.name}>
          {t('common.save')}
        </Button>
      </form>
    </Section>
  );
}

function PasswordSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { register, handleSubmit, formState, reset } = useForm<z.infer<typeof passwordSchema>>({ resolver: zodResolver(passwordSchema) });
  const change = useMutation({
    mutationFn: (v: z.infer<typeof passwordSchema>) =>
      http.post<{ revokedSessions: number }>('/me/password', { currentPassword: v.currentPassword, newPassword: v.newPassword }),
    onSuccess: (r) => {
      reset();
      toast.success(t('account.passwordChanged', { count: r.revokedSessions }));
      void qc.invalidateQueries({ queryKey: qk.sessions });
      void qc.invalidateQueries({ queryKey: qk.security });
    },
  });
  return (
    <Section title={t('account.changePassword')}>
      <form onSubmit={handleSubmit((v) => change.mutate(v))} className="grid gap-3 sm:grid-cols-3 sm:items-start" noValidate>
        <Field label={t('account.currentPassword')} htmlFor="cur-pw" error={formState.errors.currentPassword?.message}>
          <input id="cur-pw" type="password" autoComplete="current-password" className="input" {...register('currentPassword')} />
        </Field>
        <Field label={t('account.newPassword')} htmlFor="new-pw" error={formState.errors.newPassword?.message}>
          <input id="new-pw" type="password" autoComplete="new-password" className="input" {...register('newPassword')} />
        </Field>
        <Field label={t('auth.confirmPassword')} htmlFor="confirm-pw" error={formState.errors.confirm?.message}>
          <input id="confirm-pw" type="password" autoComplete="new-password" className="input" {...register('confirm')} />
        </Field>
        <div className="sm:col-span-3">
          <Button type="submit" loading={change.isPending}>
            {t('account.changePassword')}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function SessionsSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: qk.sessions, queryFn: () => http.get<SessionInfo[]>('/me/sessions') });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.sessions });
    void qc.invalidateQueries({ queryKey: qk.security });
  };
  const revoke = useMutation({ mutationFn: (id: string) => http.del(`/me/sessions/${id}`), onSuccess: refresh });
  const revokeOthers = useMutation({ mutationFn: () => http.post('/me/sessions/revoke-others'), onSuccess: refresh });
  const others = data?.filter((s) => !s.current).length ?? 0;
  return (
    <Section
      title={t('account.sessions')}
      actions={
        others > 0 && (
          <Button size="sm" variant="secondary" loading={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
            {t('account.revokeOthers')}
          </Button>
        )
      }
    >
      <ul className="divide-y divide-slate-100" data-testid="sessions">
        {data?.map((s) => (
          <li key={s.id} className="flex items-center gap-3 py-3 text-sm">
            <Monitor size={18} className="shrink-0 text-slate-400" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {describeUserAgent(s.userAgent)}
                {s.current && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">{t('account.currentSession')}</span>}
              </p>
              <p className="text-slate-500">
                {s.ip ?? '—'} · {t('account.lastActive', { time: relativeTime(s.lastUsedAt) })} · {t('account.signedIn', { time: formatDateTime(s.createdAt) })}
              </p>
            </div>
            {!s.current && (
              <Button size="sm" variant="ghost" onClick={() => revoke.mutate(s.id)}>
                {t('account.revoke')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function SecuritySection() {
  const { t } = useTranslation();
  const { data } = useQuery({ queryKey: qk.security, queryFn: () => http.get<SecurityEvent[]>('/me/security-events') });
  return (
    <Section title={t('account.securityEvents')}>
      <ul className="divide-y divide-slate-100 text-sm">
        {data?.map((e) => {
          const bad = /failed|reuse/.test(e.action);
          return (
            <li key={e.id} className="flex items-center gap-3 py-2">
              {bad ? <ShieldAlert size={16} className="shrink-0 text-rose-500" /> : <ShieldCheck size={16} className="shrink-0 text-emerald-500" />}
              <span className={`flex-1 ${bad ? 'text-rose-700' : ''}`}>{t(`audit.actions.${e.action}`, { defaultValue: e.action })}</span>
              <span className="hidden text-slate-500 sm:inline">{e.ip ?? ''}</span>
              <time className="text-slate-500" dateTime={e.createdAt}>
                {formatDateTime(e.createdAt)}
              </time>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
