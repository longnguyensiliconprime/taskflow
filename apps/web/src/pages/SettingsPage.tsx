import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button, Section } from '../components/ui';
import { http } from '../lib/api';
import { useAuth } from '../lib/auth';
import { qk, useMembers } from '../lib/queries';
import { atLeast } from '../lib/roles';
import { toast } from '../lib/toast';
import { useWorkspaceCtx } from './WorkspaceLayout';

export function SettingsPage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspaceCtx();
  const me = useAuth().user!;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const members = useMembers(workspace.id);
  const [name, setName] = useState(workspace.name);
  const [newOwner, setNewOwner] = useState('');
  const [confirmName, setConfirmName] = useState('');
  const isOwner = workspace.role === 'OWNER';

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.workspace(workspace.id) });
    void qc.invalidateQueries({ queryKey: qk.members(workspace.id) });
    void qc.invalidateQueries({ queryKey: qk.workspaces });
  };
  const rename = useMutation({
    mutationFn: () => http.patch(`/workspaces/${workspace.id}`, { name }),
    onSuccess: () => {
      refresh();
      toast.success(t('common.saved'));
    },
  });
  const transfer = useMutation({
    mutationFn: () => http.post(`/workspaces/${workspace.id}/transfer-ownership`, { userId: newOwner }),
    onSuccess: () => {
      setNewOwner('');
      refresh();
    },
  });
  const leave = useMutation({
    mutationFn: () => http.post(`/workspaces/${workspace.id}/leave`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: qk.workspace(workspace.id) });
      void qc.invalidateQueries({ queryKey: qk.workspaces });
      navigate('/');
    },
  });
  const remove = useMutation({
    mutationFn: () => http.del(`/workspaces/${workspace.id}`, { confirmName }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: qk.workspace(workspace.id) });
      void qc.invalidateQueries({ queryKey: qk.workspaces });
      navigate('/');
    },
  });

  const candidates = members.data?.filter((m) => m.userId !== me.id) ?? [];
  const target = candidates.find((m) => m.userId === newOwner);

  return (
    <div className="max-w-2xl space-y-6">
      <Section title={t('settings.general')}>
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) rename.mutate();
          }}
        >
          <input
            className="input"
            aria-label={t('workspaces.name')}
            value={name}
            maxLength={80}
            disabled={!atLeast(workspace.role, 'ADMIN')}
            onChange={(e) => setName(e.target.value)}
          />
          {atLeast(workspace.role, 'ADMIN') && (
            <Button type="submit" loading={rename.isPending} disabled={!name.trim() || name === workspace.name}>
              {t('common.save')}
            </Button>
          )}
        </form>
      </Section>

      {isOwner && (
        <Section title={t('settings.transfer')}>
          <p className="mb-3 text-sm text-slate-600">{t('settings.transferHint')}</p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <select className="input" value={newOwner} onChange={(e) => setNewOwner(e.target.value)} aria-label={t('settings.selectMember')}>
              <option value="">{t('settings.selectMember')}</option>
              {candidates.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name} ({t(`roles.${m.role}`)})
                </option>
              ))}
            </select>
            <Button
              variant="secondary"
              disabled={!target}
              loading={transfer.isPending}
              onClick={() => target && window.confirm(t('settings.transferConfirm', { name: target.name })) && transfer.mutate()}
            >
              {t('settings.transfer')}
            </Button>
          </div>
        </Section>
      )}

      <Section title={t('settings.leave')}>
        {isOwner ? (
          <p className="text-sm text-slate-600">{t('settings.ownerCannotLeave')}</p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600">{t('settings.leaveHint')}</p>
            <Button
              variant="secondary"
              loading={leave.isPending}
              onClick={() => window.confirm(t('settings.leaveConfirm', { name: workspace.name })) && leave.mutate()}
            >
              {t('settings.leave')}
            </Button>
          </div>
        )}
      </Section>

      {isOwner && (
        <Section title={t('settings.danger')} danger>
          <p className="mb-3 text-sm text-slate-600">{t('settings.deleteHint')}</p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input className="input" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={workspace.name} aria-label={t('settings.deleteWorkspace')} />
            <Button variant="danger" disabled={confirmName !== workspace.name} loading={remove.isPending} onClick={() => remove.mutate()}>
              {t('settings.deleteWorkspace')}
            </Button>
          </div>
        </Section>
      )}
    </div>
  );
}
