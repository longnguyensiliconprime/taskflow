import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Users, LayoutGrid } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Button, Field, Modal, RoleBadge, Spinner } from '../components/ui';
import { http } from '../lib/api';
import { qk, useWorkspaces } from '../lib/queries';
import type { Workspace } from '../lib/types';

const schema = z.object({ name: z.string().trim().min(1, 'validation.required').max(80, 'validation.tooLong') });

export function WorkspacesPage() {
  const { t } = useTranslation();
  const { data, isLoading } = useWorkspaces();
  const [open, setOpen] = useState(false);
  return (
    <div className="mx-auto max-w-5xl px-3 py-6 sm:px-6 sm:py-10">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('workspaces.title')}</h1>
        <Button onClick={() => setOpen(true)}>
          <Plus size={16} /> {t('workspaces.create')}
        </Button>
      </div>
      {isLoading ? (
        <Spinner />
      ) : !data?.length ? (
        <div className="card-surface p-10 text-center text-slate-600">{t('workspaces.empty')}</div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.map((w) => (
            <li key={w.id}>
              <Link to={`/w/${w.id}`} className="card-surface block p-4 transition hover:border-indigo-300 hover:shadow-md">
                <div className="mb-3 flex items-start justify-between gap-2">
                  <h2 className="font-semibold break-words">{w.name}</h2>
                  <RoleBadge role={w.role} />
                </div>
                <div className="flex gap-4 text-sm text-slate-500">
                  <span className="inline-flex items-center gap-1">
                    <Users size={14} /> {t('workspaces.memberCount', { count: w.memberCount })}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <LayoutGrid size={14} /> {t('workspaces.boardCount', { count: w.boardCount })}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <CreateWorkspaceModal open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

function CreateWorkspaceModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { register, handleSubmit, formState, reset } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  const create = useMutation({
    mutationFn: (v: z.infer<typeof schema>) => http.post<Workspace>('/workspaces', v),
    onSuccess: (ws) => {
      void qc.invalidateQueries({ queryKey: qk.workspaces });
      reset();
      onClose();
      navigate(`/w/${ws.id}`);
    },
  });
  return (
    <Modal open={open} onClose={onClose} title={t('workspaces.create')}>
      <form onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-4">
        <Field label={t('workspaces.name')} htmlFor="ws-name" error={formState.errors.name?.message}>
          <input id="ws-name" autoFocus className="input" placeholder={t('workspaces.namePlaceholder')} {...register('name')} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={create.isPending}>
            {t('common.create')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
