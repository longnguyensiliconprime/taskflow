import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { Avatar, Button, Field, RoleBadge, Section, Spinner } from '../components/ui';
import { http } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, relativeTime } from '../lib/format';
import { qk, useMembers } from '../lib/queries';
import { assignableRoles, atLeast, canManageMember } from '../lib/roles';
import type { Invite, Role, Workspace } from '../lib/types';
import { toast } from '../lib/toast';
import { useWorkspaceCtx } from './WorkspaceLayout';

export function MembersPage() {
  const { workspace } = useWorkspaceCtx();
  return (
    <div className="space-y-6">
      <MemberList workspace={workspace} />
      {atLeast(workspace.role, 'ADMIN') && <InviteSection workspace={workspace} />}
    </div>
  );
}

function MemberList({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const me = useAuth().user!;
  const qc = useQueryClient();
  const { data, isLoading } = useMembers(workspace.id);
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: qk.members(workspace.id) });
    void qc.invalidateQueries({ queryKey: qk.workspaces });
  };
  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) => http.patch(`/workspaces/${workspace.id}/members/${userId}`, { role }),
    onSuccess: () => {
      invalidate();
      toast.success(t('common.saved'));
    },
    onError: invalidate,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => http.del(`/workspaces/${workspace.id}/members/${userId}`),
    onSuccess: invalidate,
  });
  if (isLoading) return <Spinner />;
  return (
    <Section title={`${t('members.title')} (${data?.length ?? 0})`}>
      <ul className="divide-y divide-slate-100">
        {data?.map((m) => {
          const manageable = m.userId !== me.id && canManageMember(workspace.role, m.role);
          return (
            <li key={m.userId} className="flex flex-wrap items-center gap-3 py-3" data-testid={`member-${m.email}`}>
              <Avatar name={m.name} size={32} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {m.name} {m.userId === me.id && <span className="text-sm font-normal text-slate-500">({t('common.you')})</span>}
                </p>
                <p className="truncate text-sm text-slate-500">
                  {m.email} · {t('members.joined', { time: relativeTime(m.joinedAt) })}
                </p>
              </div>
              {manageable ? (
                <select
                  aria-label={t('members.role')}
                  className="input w-auto py-1.5"
                  value={m.role}
                  onChange={(e) => changeRole.mutate({ userId: m.userId, role: e.target.value as Role })}
                >
                  {assignableRoles(workspace.role).map((r) => (
                    <option key={r} value={r}>
                      {t(`roles.${r}`)}
                    </option>
                  ))}
                </select>
              ) : (
                <RoleBadge role={m.role} />
              )}
              {manageable && (
                <button
                  className="rounded p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  aria-label={t('members.remove')}
                  title={t('members.remove')}
                  onClick={() => window.confirm(t('members.removeConfirm', { name: m.name })) && remove.mutate(m.userId)}
                >
                  <Trash2 size={16} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const inviteSchema = z.object({
  role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']),
  expiresInDays: z.coerce.number().int().min(1).max(30),
  maxUses: z.string(),
});

function InviteSection({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const invites = useQuery({ queryKey: qk.invites(workspace.id), queryFn: () => http.get<Invite[]>(`/workspaces/${workspace.id}/invites`) });
  const roles = assignableRoles(workspace.role);
  const { register, handleSubmit } = useForm<z.input<typeof inviteSchema>, unknown, z.output<typeof inviteSchema>>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { role: 'MEMBER', expiresInDays: 7, maxUses: '' },
  });
  const create = useMutation({
    mutationFn: (v: z.output<typeof inviteSchema>) =>
      http.post<{ token: string }>(`/workspaces/${workspace.id}/invites`, {
        role: v.role,
        expiresInDays: v.expiresInDays,
        ...(v.maxUses ? { maxUses: Number(v.maxUses) } : {}),
      }),
    onSuccess: (r) => {
      setLink(`${window.location.origin}/invite/${r.token}`);
      setCopied(false);
      void qc.invalidateQueries({ queryKey: qk.invites(workspace.id) });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => http.del(`/workspaces/${workspace.id}/invites/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.invites(workspace.id) }),
  });
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      (document.getElementById('invite-link') as HTMLInputElement | null)?.select();
    }
  };

  return (
    <Section title={t('members.inviteTitle')}>
      <p className="mb-4 text-sm text-slate-600">{t('members.inviteHint')}</p>
      <form onSubmit={handleSubmit((v) => create.mutate(v))} className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
        <Field label={t('members.role')} htmlFor="inv-role">
          <select id="inv-role" className="input" {...register('role')}>
            {roles.map((r) => (
              <option key={r} value={r}>
                {t(`roles.${r}`)} · {t(`roleDesc.${r}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('members.expiresIn')} htmlFor="inv-exp">
          <select id="inv-exp" className="input" {...register('expiresInDays')}>
            {[1, 7, 30].map((d) => (
              <option key={d} value={d}>
                {t('members.days', { count: d })}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('members.maxUses')} htmlFor="inv-max">
          <select id="inv-max" className="input" {...register('maxUses')}>
            <option value="">{t('members.unlimited')}</option>
            {[1, 5, 10, 25].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
        <Button type="submit" loading={create.isPending}>
          <Link2 size={16} /> {t('members.createLink')}
        </Button>
      </form>

      {link && (
        <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3">
          <p className="text-sm font-medium text-emerald-800">{t('members.linkReady')}</p>
          <p className="mb-2 text-xs text-emerald-700">{t('members.linkOnce')}</p>
          <div className="flex gap-2">
            <input id="invite-link" readOnly value={link} className="input font-mono text-xs" onFocus={(e) => e.target.select()} aria-label="invite link" />
            <Button variant="secondary" onClick={copy}>
              {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? t('common.copied') : t('common.copy')}
            </Button>
          </div>
        </div>
      )}

      <h3 className="mt-6 mb-2 text-sm font-semibold text-slate-700">{t('members.activeInvites')}</h3>
      {!invites.data?.length ? (
        <p className="text-sm text-slate-500">{t('members.noInvites')}</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {invites.data.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <RoleBadge role={i.role} />
              <span className="text-slate-600">{t('members.uses', { used: i.useCount, max: i.maxUses ?? '∞' })}</span>
              <span className="text-slate-500">{t('members.expires', { time: formatDateTime(i.expiresAt) })}</span>
              <span className="text-slate-400">{t('members.by', { name: i.createdBy.name })}</span>
              <Button size="sm" variant="ghost" className="ml-auto text-rose-600" onClick={() => revoke.mutate(i.id)}>
                {t('members.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
