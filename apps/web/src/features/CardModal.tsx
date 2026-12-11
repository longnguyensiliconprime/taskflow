import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { Markdown } from '../components/Markdown';
import { Avatar, Button, Field, Modal, Spinner } from '../components/ui';
import { http } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dueDateFromInput, dueDateInputValue, errorMessage, relativeTime } from '../lib/format';
import { qk } from '../lib/queries';
import { atLeast } from '../lib/roles';
import { toast } from '../lib/toast';
import type { BoardDetail, CardDetail, Comment, Priority } from '../lib/types';

const PRIORITIES: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

const cardSchema = z.object({
  title: z.string().trim().min(1, 'validation.required').max(200, 'validation.tooLong'),
  description: z.string().max(10000, 'validation.tooLong'),
  assigneeId: z.string(),
  dueDate: z.string(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
});
type CardForm = z.infer<typeof cardSchema>;

const commentSchema = z.object({ body: z.string().trim().min(1, 'validation.required').max(5000, 'validation.tooLong') });

export function CardModal({ cardId, board, onClose }: { cardId: string; board: BoardDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const { data, isLoading, error } = useQuery({ queryKey: qk.card(cardId), queryFn: () => http.get<CardDetail>(`/cards/${cardId}`) });
  return (
    <Modal open wide onClose={onClose} title={data?.title ?? t('common.loading')}>
      {isLoading ? <Spinner /> : error ? <p className="text-rose-700">{errorMessage(error)}</p> : data ? <CardBody card={data} board={board} onClose={onClose} /> : null}
    </Modal>
  );
}

function toForm(c: CardDetail): CardForm {
  return {
    title: c.title,
    description: c.description ?? '',
    assigneeId: c.assignee?.id ?? '',
    dueDate: dueDateInputValue(c.dueDate),
    priority: c.priority,
  };
}

function CardBody({ card, board, onClose }: { card: CardDetail; board: BoardDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canEdit = card.permissions.canEdit;
  const [tab, setTab] = useState<'write' | 'preview'>(card.description ? 'preview' : 'write');
  const { register, handleSubmit, formState, reset, watch } = useForm<CardForm>({ resolver: zodResolver(cardSchema), defaultValues: toForm(card) });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.card(card.id) });
    void qc.invalidateQueries({ queryKey: qk.board(board.board.id) });
    void qc.invalidateQueries({ queryKey: qk.archived(board.board.id) });
  };

  const save = useMutation({
    mutationFn: (v: CardForm) => {
      const d = formState.dirtyFields;
      return http.patch(`/cards/${card.id}`, {
        ...(d.title ? { title: v.title } : {}),
        ...(d.description ? { description: v.description || null } : {}),
        ...(d.assigneeId ? { assigneeId: v.assigneeId || null } : {}),
        ...(d.dueDate ? { dueDate: dueDateFromInput(v.dueDate) } : {}),
        ...(d.priority ? { priority: v.priority } : {}),
      });
    },
    onSuccess: (_r, v) => {
      reset(v);
      refresh();
      toast.success(t('common.saved'));
    },
  });
  const move = useMutation({
    mutationFn: (columnId: string) => http.post(`/cards/${card.id}/move`, { columnId, index: 10_000 }),
    onSettled: refresh,
  });
  const archive = useMutation({ mutationFn: () => http.post(`/cards/${card.id}/${card.archivedAt ? 'restore' : 'archive'}`), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: () => http.del(`/cards/${card.id}`),
    onSuccess: () => {
      onClose();
      qc.removeQueries({ queryKey: qk.card(card.id) });
      refresh();
    },
  });

  return (
    <div className="space-y-5">
      {card.archivedAt && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {t('card.archivedBanner')}
          {canEdit && (
            <Button size="sm" variant="secondary" loading={archive.isPending} onClick={() => archive.mutate()}>
              <ArchiveRestore size={14} /> {t('card.restore')}
            </Button>
          )}
        </div>
      )}
      <form onSubmit={handleSubmit((v) => save.mutate(v))} className="grid gap-5 md:grid-cols-[1fr_15rem]">
        <fieldset disabled={!canEdit} className="min-w-0 space-y-4">
          <Field label={t('card.title')} htmlFor="card-title" error={formState.errors.title?.message}>
            <input id="card-title" className="input font-medium" {...register('title')} />
          </Field>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="label mb-0">{t('card.description')}</span>
              {canEdit && (
                <div className="flex rounded-md bg-slate-100 p-0.5 text-xs">
                  {(['write', 'preview'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setTab(k)}
                      className={`rounded px-2 py-1 ${tab === k ? 'bg-white shadow-sm' : 'text-slate-500'}`}
                    >
                      {t(`card.${k}`)}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {canEdit && tab === 'write' ? (
              <>
                <textarea rows={7} className="input font-mono text-[13px]" aria-label={t('card.description')} {...register('description')} />
                <p className="mt-1 text-xs text-slate-500">{t('card.markdownHint')}</p>
              </>
            ) : (
              <div className="min-h-16 rounded-md border border-slate-200 bg-slate-50 p-3">
                {watch('description') ? <Markdown>{watch('description')}</Markdown> : <p className="text-sm text-slate-400">{t('card.noDescription')}</p>}
              </div>
            )}
          </div>
        </fieldset>

        <aside className="space-y-3">
          <Field label={t('card.column')} htmlFor="card-column">
            <select
              id="card-column"
              className="input"
              value={card.columnId}
              disabled={!canEdit || !!card.archivedAt || move.isPending}
              onChange={(e) => move.mutate(e.target.value)}
            >
              {board.columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <fieldset disabled={!canEdit} className="space-y-3">
            <Field label={t('card.assignee')} htmlFor="card-assignee">
              <select id="card-assignee" className="input" {...register('assigneeId')}>
                <option value="">{t('card.unassigned')}</option>
                {card.assignee && !board.assignees.some((a) => a.id === card.assignee!.id) && <option value={card.assignee.id}>{card.assignee.name}</option>}
                {board.assignees.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('card.dueDate')} htmlFor="card-due">
              <input id="card-due" type="date" className="input" {...register('dueDate')} />
            </Field>
            <Field label={t('card.priority')} htmlFor="card-priority">
              <select id="card-priority" className="input" {...register('priority')}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {t(`priority.${p}`)}
                  </option>
                ))}
              </select>
            </Field>
          </fieldset>
          {canEdit && (
            <Button type="submit" className="w-full" disabled={!formState.isDirty} loading={save.isPending}>
              {t('common.save')}
            </Button>
          )}
          <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
            {canEdit && !card.archivedAt && (
              <Button size="sm" variant="secondary" loading={archive.isPending} onClick={() => archive.mutate()}>
                <Archive size={14} /> {t('card.archive')}
              </Button>
            )}
            {card.permissions.canDelete && (
              <Button size="sm" variant="ghost" className="text-rose-600" onClick={() => window.confirm(t('card.deleteConfirm')) && remove.mutate()}>
                <Trash2 size={14} /> {t('card.delete')}
              </Button>
            )}
          </div>
          {card.createdBy && <p className="text-xs text-slate-500">{t('card.createdBy', { name: card.createdBy.name, time: relativeTime(card.createdAt) })}</p>}
        </aside>
      </form>
      <Comments card={card} board={board} />
    </div>
  );
}

function Comments({ card, board }: { card: CardDetail; board: BoardDetail }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { register, handleSubmit, reset, formState } = useForm<z.infer<typeof commentSchema>>({ resolver: zodResolver(commentSchema) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.card(card.id) });
    void qc.invalidateQueries({ queryKey: qk.board(board.board.id) });
  };
  const add = useMutation({
    mutationFn: (v: z.infer<typeof commentSchema>) => http.post(`/cards/${card.id}/comments`, v),
    onSuccess: () => {
      reset({ body: '' });
      refresh();
    },
  });
  const submit = handleSubmit((v) => add.mutate(v));
  return (
    <section className="border-t border-slate-100 pt-4">
      <h3 className="mb-3 text-sm font-semibold">
        {t('card.comments')} ({card.comments.length})
      </h3>
      <ul className="mb-4 space-y-3">
        {card.comments.length === 0 && <li className="text-sm text-slate-400">{t('card.noComments')}</li>}
        {card.comments.map((c) => (
          <CommentItem key={c.id} comment={c} canModerate={atLeast(board.myRole, 'ADMIN')} onChanged={refresh} />
        ))}
      </ul>
      {card.permissions.canComment && (
        <form onSubmit={submit} className="space-y-2">
          <textarea
            rows={3}
            className="input"
            placeholder={t('card.commentPlaceholder')}
            aria-label={t('card.commentPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit();
            }}
            {...register('body')}
          />
          {formState.errors.body?.message && <p className="text-xs text-rose-600">{t(formState.errors.body.message)}</p>}
          <Button type="submit" size="sm" loading={add.isPending}>
            {t('card.addComment')}
          </Button>
        </form>
      )}
    </section>
  );
}

function CommentItem({ comment, canModerate, onChanged }: { comment: Comment; canModerate: boolean; onChanged: () => void }) {
  const { t } = useTranslation();
  const me = useAuth().user!;
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(comment.body);
  const mine = comment.author.id === me.id;
  const edit = useMutation({
    mutationFn: () => http.patch(`/comments/${comment.id}`, { body: body.trim() }),
    onSuccess: () => {
      setEditing(false);
      onChanged();
    },
  });
  const remove = useMutation({ mutationFn: () => http.del(`/comments/${comment.id}`), onSuccess: onChanged });
  const edited = new Date(comment.updatedAt).getTime() - new Date(comment.createdAt).getTime() > 1000;
  return (
    <li className="flex gap-3" data-testid="comment">
      <Avatar name={comment.author.name} size={28} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
          <span className="font-medium text-slate-800">{comment.author.name}</span>
          <time dateTime={comment.createdAt}>{relativeTime(comment.createdAt)}</time>
          {edited && <span>({t('card.edited')})</span>}
          <span className="ml-auto flex gap-1">
            {mine && !editing && (
              <button className="rounded p-1 hover:bg-slate-100" aria-label={t('common.edit')} onClick={() => setEditing(true)}>
                <Pencil size={12} />
              </button>
            )}
            {(mine || canModerate) && (
              <button
                className="rounded p-1 hover:bg-rose-50 hover:text-rose-600"
                aria-label={t('common.delete')}
                onClick={() => window.confirm(t('card.deleteCommentConfirm')) && remove.mutate()}
              >
                <Trash2 size={12} />
              </button>
            )}
          </span>
        </div>
        {editing ? (
          <div className="mt-1 space-y-2">
            <textarea className="input" rows={3} value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} aria-label={t('common.edit')} />
            <div className="flex gap-2">
              <Button size="sm" disabled={!body.trim()} loading={edit.isPending} onClick={() => edit.mutate()}>
                {t('common.save')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setBody(comment.body);
                  setEditing(false);
                }}
              >
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-0.5 rounded-md bg-slate-50 px-3 py-2">
            <Markdown>{comment.body}</Markdown>
          </div>
        )}
      </div>
    </li>
  );
}
