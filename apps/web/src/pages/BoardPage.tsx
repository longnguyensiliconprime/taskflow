import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ChevronLeft, Eye, Settings, Wifi, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { z } from 'zod';
import { Avatar, Button, Field, Modal, Spinner } from '../components/ui';
import { CardModal } from '../features/CardModal';
import { Kanban } from '../features/Kanban';
import { http } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useBoardRealtime, type RealtimeStatus } from '../lib/realtime';
import { toast } from '../lib/toast';
import type { Ref } from '../lib/types';
import { formatDateTime } from '../lib/format';
import { qk, useBoard } from '../lib/queries';
import type { ArchivedCard, BoardDetail } from '../lib/types';
import { boardSchema, VisibilityField, VisibilityIcon } from './BoardsPage';
import { NotFound } from './NotFound';

export function BoardPage() {
  const { t } = useTranslation();
  const { wsId = '', boardId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const me = useAuth().user!;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const rt = useBoardRealtime(boardId, me.id, (reason) => {
    toast.info(t(reason === 'deleted' ? 'realtime.boardDeleted' : 'realtime.accessLost'));
    qc.removeQueries({ queryKey: qk.board(boardId) });
    void qc.invalidateQueries({ queryKey: qk.boards(wsId) });
    navigate(`/w/${wsId}`, { replace: true });
  });
  const { data, isLoading, isError } = useBoard(boardId, { poll: rt.status === 'offline' });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const cardId = params.get('card');

  if (isLoading) return <Spinner />;
  if (isError || !data) return <NotFound />;
  const openCard = (id: string) => setParams({ card: id });

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:px-6">
        <Link to={`/w/${wsId}`} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label={t('common.back')}>
          <ChevronLeft size={20} />
        </Link>
        <VisibilityIcon visibility={data.board.visibility} />
        <h1 className="min-w-0 truncate text-lg font-semibold sm:text-xl">{data.board.name}</h1>
        {!data.permissions.canEdit && (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-700">
            <Eye size={12} /> {t('board.readOnly')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Presence users={rt.presence} me={me.id} />
          <ConnectionStatus status={rt.status} />
          <Button size="sm" variant="secondary" onClick={() => setArchivedOpen(true)}>
            <Archive size={14} /> <span className="hidden sm:inline">{t('board.archived')}</span>
          </Button>
          {data.permissions.canManage && (
            <Button size="sm" variant="secondary" onClick={() => setSettingsOpen(true)} aria-label={t('board.settings')}>
              <Settings size={14} /> <span className="hidden sm:inline">{t('board.settings')}</span>
            </Button>
          )}
        </div>
        {data.board.description && <p className="w-full text-sm text-slate-600">{data.board.description}</p>}
      </div>
      <Kanban data={data} onOpenCard={openCard} />
      {cardId && <CardModal key={cardId} cardId={cardId} board={data} onClose={() => setParams({})} />}
      {settingsOpen && <BoardSettingsModal data={data} wsId={wsId} onClose={() => setSettingsOpen(false)} />}
      {archivedOpen && (
        <ArchivedModal
          boardId={boardId}
          onClose={() => setArchivedOpen(false)}
          onOpen={(id) => {
            setArchivedOpen(false);
            openCard(id);
          }}
        />
      )}
    </div>
  );
}

function Presence({ users, me }: { users: Ref[]; me: string }) {
  const { t } = useTranslation();
  const others = users.filter((u) => u.id !== me);
  if (!others.length) return null;
  const shown = others.slice(0, 4);
  return (
    <div className="flex items-center" data-testid="presence" aria-label={t('realtime.viewing', { names: others.map((u) => u.name).join(', ') })} title={t('realtime.viewing', { names: others.map((u) => u.name).join(', ') })}>
      {shown.map((u) => (
        <span key={u.id} className="-ml-1.5 rounded-full ring-2 ring-white first:ml-0">
          <Avatar name={u.name} size={26} />
        </span>
      ))}
      {others.length > shown.length && <span className="ml-1 text-xs text-slate-500">+{others.length - shown.length}</span>}
    </div>
  );
}

function ConnectionStatus({ status }: { status: RealtimeStatus }) {
  const { t } = useTranslation();
  const online = status === 'online';
  return (
    <span
      data-testid="rt-status"
      data-status={status}
      title={t(`realtime.status.${status}`)}
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${online ? 'bg-emerald-50 text-emerald-700' : status === 'offline' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'}`}
    >
      {online ? <Wifi size={12} /> : <WifiOff size={12} />}
      <span className="hidden md:inline">{t(`realtime.status.${status}`)}</span>
    </span>
  );
}

function BoardSettingsModal({ data, wsId, onClose }: { data: BoardDetail; wsId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { register, handleSubmit, formState } = useForm<z.infer<typeof boardSchema>>({
    resolver: zodResolver(boardSchema),
    defaultValues: { name: data.board.name, description: data.board.description ?? '', visibility: data.board.visibility },
  });
  const save = useMutation({
    mutationFn: (v: z.infer<typeof boardSchema>) => http.patch(`/boards/${data.board.id}`, { ...v, description: v.description || null }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.board(data.board.id) });
      void qc.invalidateQueries({ queryKey: qk.boards(wsId) });
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => http.del(`/boards/${data.board.id}`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: qk.board(data.board.id) });
      void qc.invalidateQueries({ queryKey: qk.boards(wsId) });
      navigate(`/w/${wsId}`);
    },
  });
  return (
    <Modal open onClose={onClose} title={t('board.settings')}>
      <form onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4">
        <Field label={t('boards.name')} htmlFor="bs-name" error={formState.errors.name?.message}>
          <input id="bs-name" className="input" {...register('name')} />
        </Field>
        <Field label={t('boards.description')} htmlFor="bs-desc" error={formState.errors.description?.message}>
          <textarea id="bs-desc" rows={2} className="input" {...register('description')} />
        </Field>
        <VisibilityField register={register} />
        <div className="flex flex-wrap justify-between gap-2 pt-2">
          <Button variant="ghost" className="text-rose-600" onClick={() => window.confirm(t('board.deleteBoardConfirm', { name: data.board.name })) && remove.mutate()}>
            {t('board.deleteBoard')}
          </Button>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function ArchivedModal({ boardId, onClose, onOpen }: { boardId: string; onClose: () => void; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const { data, isLoading } = useQuery({ queryKey: qk.archived(boardId), queryFn: () => http.get<ArchivedCard[]>(`/boards/${boardId}/archived-cards`) });
  return (
    <Modal open onClose={onClose} title={t('board.archived')}>
      {isLoading ? (
        <Spinner />
      ) : !data?.length ? (
        <p className="text-sm text-slate-500">{t('board.noArchived')}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.map((c) => (
            <li key={c.id}>
              <button className="w-full rounded px-2 py-2 text-left hover:bg-slate-50" onClick={() => onOpen(c.id)}>
                <span className="block font-medium break-words">{c.title}</span>
                <span className="text-xs text-slate-500">
                  {c.column.name} · {formatDateTime(c.archivedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
