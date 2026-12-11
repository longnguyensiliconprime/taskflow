import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Globe, Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Button, Field, Modal, Spinner } from '../components/ui';
import { http } from '../lib/api';
import { qk, useBoards } from '../lib/queries';
import { atLeast } from '../lib/roles';
import type { BoardSummary } from '../lib/types';
import { useWorkspaceCtx } from './WorkspaceLayout';

export const boardSchema = z.object({
  name: z.string().trim().min(1, 'validation.required').max(100, 'validation.tooLong'),
  description: z.string().max(2000, 'validation.tooLong').optional(),
  visibility: z.enum(['WORKSPACE', 'PRIVATE']),
});
const createSchema = boardSchema.extend({ columns: z.string().max(600, 'validation.tooLong') });

export function VisibilityIcon({ visibility }: { visibility: BoardSummary['visibility'] }) {
  const { t } = useTranslation();
  return visibility === 'PRIVATE' ? (
    <Lock size={14} className="text-slate-500" aria-label={t('visibility.PRIVATE')} />
  ) : (
    <Globe size={14} className="text-slate-400" aria-label={t('visibility.WORKSPACE')} />
  );
}

export function BoardsPage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspaceCtx();
  const { data, isLoading } = useBoards(workspace.id);
  const [open, setOpen] = useState(false);
  const canCreate = atLeast(workspace.role, 'MEMBER');
  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('boards.title')}</h2>
        {canCreate && (
          <Button onClick={() => setOpen(true)}>
            <Plus size={16} /> {t('boards.create')}
          </Button>
        )}
      </div>
      {isLoading ? (
        <Spinner />
      ) : !data?.length ? (
        <div className="card-surface p-10 text-center text-slate-600">{t('boards.empty')}</div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.map((b) => (
            <li key={b.id}>
              <Link to={`b/${b.id}`} className="card-surface flex h-full flex-col p-4 transition hover:border-indigo-300 hover:shadow-md">
                <div className="mb-1 flex items-center gap-2">
                  <VisibilityIcon visibility={b.visibility} />
                  <h3 className="font-semibold break-words">{b.name}</h3>
                </div>
                {b.description && <p className="mb-2 line-clamp-2 text-sm text-slate-600">{b.description}</p>}
                <div className="mt-auto flex flex-wrap gap-x-3 pt-2 text-xs text-slate-500">
                  <span>{t('boards.cardCount', { count: b.cardCount })}</span>
                  {b.createdBy && <span>{t('boards.createdBy', { name: b.createdBy.name })}</span>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {canCreate && <CreateBoardModal wsId={workspace.id} open={open} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function VisibilityField({ register }: { register: ReturnType<typeof useForm<z.infer<typeof boardSchema>>>['register'] }) {
  const { t } = useTranslation();
  return (
    <fieldset>
      <legend className="label">{t('boards.visibility')}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {(['WORKSPACE', 'PRIVATE'] as const).map((v) => (
          <label key={v} className="flex cursor-pointer gap-2 rounded-md border border-slate-200 p-3 text-sm has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50">
            <input type="radio" value={v} {...register('visibility')} className="mt-0.5" />
            <span>
              <span className="block font-medium">{t(`visibility.${v}`)}</span>
              <span className="text-xs text-slate-500">{t(`visibility.${v}_desc`)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function CreateBoardModal({ wsId, open, onClose }: { wsId: string; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { register, handleSubmit, formState, reset } = useForm<z.infer<typeof createSchema>>({
    resolver: zodResolver(createSchema),
    values: { name: '', description: '', visibility: 'WORKSPACE', columns: t('boards.defaultColumnNames') },
  });
  const create = useMutation({
    mutationFn: (v: z.infer<typeof createSchema>) =>
      http.post<{ id: string }>(`/workspaces/${wsId}/boards`, {
        name: v.name,
        description: v.description || undefined,
        visibility: v.visibility,
        columns: v.columns.split(',').map((c) => c.trim()).filter(Boolean).slice(0, 10),
      }),
    onSuccess: (b) => {
      void qc.invalidateQueries({ queryKey: qk.boards(wsId) });
      reset();
      onClose();
      navigate(`/w/${wsId}/b/${b.id}`);
    },
  });
  return (
    <Modal open={open} onClose={onClose} title={t('boards.create')}>
      <form onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-4">
        <Field label={t('boards.name')} htmlFor="board-name" error={formState.errors.name?.message}>
          <input id="board-name" autoFocus className="input" {...register('name')} />
        </Field>
        <Field label={`${t('boards.description')} (${t('common.optional')})`} htmlFor="board-desc" error={formState.errors.description?.message}>
          <textarea id="board-desc" rows={2} className="input" {...register('description')} />
        </Field>
        <VisibilityField register={register as never} />
        <Field label={t('boards.defaultColumns')} htmlFor="board-cols" hint={t('boards.defaultColumnsHint')} error={formState.errors.columns?.message}>
          <input id="board-cols" className="input" {...register('columns')} />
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
