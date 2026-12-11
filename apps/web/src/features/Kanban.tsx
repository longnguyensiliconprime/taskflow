import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlignLeft, Calendar, GripVertical, MessageSquare, Paperclip, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Button } from '../components/ui';
import { http } from '../lib/api';
import { formatDueDate, isOverdue } from '../lib/format';
import { qk } from '../lib/queries';
import { overwriteNotice } from '../lib/realtime';
import type { BoardDetail, CardSummary, Overwrite, Priority } from '../lib/types';

type ColState = { id: string; name: string; cardIds: string[] };

const colKey = (id: string) => `col:${id}`;
const isColKey = (id: UniqueIdentifier) => String(id).startsWith('col:');
const fromColKey = (id: UniqueIdentifier) => String(id).slice(4);
const toCols = (d: BoardDetail): ColState[] => d.columns.map((c) => ({ id: c.id, name: c.name, cardIds: c.cards.map((x) => x.id) }));

/** Rewrites the cached board to match a local layout, so the UI does not snap back while the move request runs. */
function applyLayout(old: BoardDetail, cols: ColState[]): BoardDetail {
  const cards = new Map(old.columns.flatMap((c) => c.cards).map((c) => [c.id, c]));
  const meta = new Map(old.columns.map((c) => [c.id, c]));
  return {
    ...old,
    columns: cols
      .filter((c) => meta.has(c.id))
      .map((c, i) => ({
        ...meta.get(c.id)!,
        position: i,
        cards: c.cardIds.filter((id) => cards.has(id)).map((id, j) => ({ ...cards.get(id)!, columnId: c.id, position: j })),
      })),
  };
}

const collision: CollisionDetection = (args) => {
  if (args.active.data.current?.type === 'column') {
    return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => isColKey(c.id)) });
  }
  const pointer = pointerWithin(args);
  const hits = pointer.length ? pointer : rectIntersection(args);
  // Prefer a card under the pointer over the column that contains it.
  const card = hits.find((h) => !isColKey(h.id));
  return card ? [card] : hits.slice(0, 1);
};

export function Kanban({ data, onOpenCard }: { data: BoardDetail; onOpenCard: (id: string) => void }) {
  const qc = useQueryClient();
  const boardId = data.board.id;
  const canEdit = data.permissions.canEdit;
  const [cols, setCols] = useState(() => toCols(data));
  const [active, setActive] = useState<{ type: 'card' | 'column'; id: string } | null>(null);
  const dragging = useRef(false);
  const origin = useRef<{ columnId: string; index: number } | null>(null);
  const cardsById = useMemo(() => new Map(data.columns.flatMap((c) => c.cards).map((c) => [c.id, c])), [data]);

  useEffect(() => {
    if (!dragging.current) setCols(toCols(data));
  }, [data]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      // Enter is reserved for opening a card; Space picks it up.
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );

  const invalidate = () => qc.invalidateQueries({ queryKey: qk.board(boardId) });
  const moveCard = useMutation({
    mutationFn: (v: { cardId: string; columnId: string; index: number }) => {
      const baseVersion = data.columns.flatMap((c) => c.cards).find((c) => c.id === v.cardId)?.version;
      return http.post<{ overwritten: Overwrite[] }>(`/cards/${v.cardId}/move`, { columnId: v.columnId, index: v.index, baseVersion });
    },
    onSuccess: (r) => overwriteNotice(r.overwritten, data),
    onSettled: invalidate,
  });
  const moveColumn = useMutation({
    mutationFn: (v: { columnId: string; index: number }) => http.post(`/columns/${v.columnId}/move`, { index: v.index }),
    onSettled: invalidate,
  });

  const findCol = (cardId: string, list = cols) => list.find((c) => c.cardIds.includes(cardId));

  const commit = (next: ColState[]) => {
    setCols(next);
    void qc.cancelQueries({ queryKey: qk.board(boardId) });
    qc.setQueryData<BoardDetail>(qk.board(boardId), (old) => (old ? applyLayout(old, next) : old));
  };

  const onDragStart = ({ active: a }: DragStartEvent) => {
    dragging.current = true;
    if (isColKey(a.id)) {
      setActive({ type: 'column', id: fromColKey(a.id) });
      return;
    }
    const id = String(a.id);
    const col = findCol(id);
    origin.current = col ? { columnId: col.id, index: col.cardIds.indexOf(id) } : null;
    setActive({ type: 'card', id });
  };

  const onDragOver = ({ active: a, over }: DragOverEvent) => {
    if (!over || isColKey(a.id)) return;
    const activeId = String(a.id);
    setCols((prev) => {
      const from = findCol(activeId, prev);
      const to = isColKey(over.id) ? prev.find((c) => c.id === fromColKey(over.id)) : findCol(String(over.id), prev);
      if (!from || !to || from.id === to.id) return prev;
      let index = to.cardIds.length;
      if (!isColKey(over.id)) {
        const rect = a.rect.current.translated;
        const below = rect ? rect.top > over.rect.top + over.rect.height / 2 : false;
        index = to.cardIds.indexOf(String(over.id)) + (below ? 1 : 0);
      }
      return prev.map((c) =>
        c.id === from.id
          ? { ...c, cardIds: c.cardIds.filter((id) => id !== activeId) }
          : c.id === to.id
            ? { ...c, cardIds: [...c.cardIds.slice(0, index), activeId, ...c.cardIds.slice(index)] }
            : c,
      );
    });
  };

  const reset = () => {
    dragging.current = false;
    origin.current = null;
    setActive(null);
  };

  const onDragEnd = ({ active: a, over }: DragEndEvent) => {
    const start = origin.current;
    reset();
    if (!over) {
      setCols(toCols(data));
      return;
    }
    if (isColKey(a.id)) {
      if (!isColKey(over.id) || over.id === a.id) return;
      const from = cols.findIndex((c) => c.id === fromColKey(a.id));
      const to = cols.findIndex((c) => c.id === fromColKey(over.id));
      commit(arrayMove(cols, from, to));
      moveColumn.mutate({ columnId: fromColKey(a.id), index: to });
      return;
    }
    const activeId = String(a.id);
    const col = findCol(activeId);
    if (!col || !start) return;
    let next = cols;
    if (!isColKey(over.id) && over.id !== a.id && findCol(String(over.id))?.id === col.id) {
      const oldIndex = col.cardIds.indexOf(activeId);
      const newIndex = col.cardIds.indexOf(String(over.id));
      next = cols.map((c) => (c.id === col.id ? { ...c, cardIds: arrayMove(c.cardIds, oldIndex, newIndex) } : c));
    }
    const index = next.find((c) => c.id === col.id)!.cardIds.indexOf(activeId);
    if (col.id === start.columnId && index === start.index) {
      setCols(next);
      return;
    }
    commit(next);
    moveCard.mutate({ cardId: activeId, columnId: col.id, index });
  };

  const activeCard = active?.type === 'card' ? cardsById.get(active.id) : undefined;
  const activeColumn = active?.type === 'column' ? cols.find((c) => c.id === active.id) : undefined;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        reset();
        setCols(toCols(data));
      }}
    >
      <div className="flex min-h-0 flex-1 snap-x snap-mandatory items-start gap-3 overflow-x-auto px-3 pb-4 sm:snap-none sm:px-6" data-testid="kanban">
        <SortableContext items={cols.map((c) => colKey(c.id))} strategy={horizontalListSortingStrategy}>
          {cols.map((col) => (
            <KanbanColumn
              key={col.id}
              column={col}
              cards={col.cardIds.map((id) => cardsById.get(id)).filter((c): c is CardSummary => !!c)}
              canEdit={canEdit}
              boardId={boardId}
              onOpenCard={onOpenCard}
            />
          ))}
        </SortableContext>
        {canEdit && <AddColumn boardId={boardId} />}
      </div>
      <DragOverlay>
        {activeCard ? <CardTile card={activeCard} className="rotate-2 shadow-xl" /> : null}
        {activeColumn ? (
          <div className="w-72 rounded-xl bg-slate-200/90 p-3 font-semibold shadow-xl">{activeColumn.name}</div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function KanbanColumn({
  column,
  cards,
  canEdit,
  boardId,
  onOpenCard,
}: {
  column: ColState;
  cards: CardSummary[];
  canEdit: boolean;
  boardId: string;
  onOpenCard: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: colKey(column.id),
    data: { type: 'column' },
    disabled: !canEdit,
  });
  return (
    <section
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`flex max-h-full w-[85vw] max-w-[20rem] shrink-0 snap-center flex-col rounded-xl bg-slate-100 sm:w-72 ${isDragging ? 'opacity-40' : ''}`}
      aria-label={column.name}
      data-testid={`column-${column.name}`}
    >
      <div className="flex items-center gap-1 px-2 pt-2 pb-1">
        {canEdit && (
          <button
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            className="cursor-grab touch-none rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-600 active:cursor-grabbing"
            aria-label={t('board.dragColumn')}
            title={t('board.dragColumn')}
          >
            <GripVertical size={16} />
          </button>
        )}
        <ColumnTitle columnId={column.id} name={column.name} boardId={boardId} canEdit={canEdit} />
        <span className="rounded-full bg-slate-200 px-2 text-xs text-slate-600">{cards.length}</span>
      </div>
      <SortableContext items={column.cardIds} strategy={verticalListSortingStrategy}>
        <ol className="flex min-h-14 flex-1 flex-col gap-2 overflow-y-auto px-2 pt-1 pb-2">
          {cards.map((card) => (
            <SortableCard key={card.id} card={card} canEdit={canEdit} onOpen={() => onOpenCard(card.id)} />
          ))}
          {cards.length === 0 && (
            <li className="rounded-lg border-2 border-dashed border-slate-300 p-3 text-center text-xs text-slate-400">{t('board.emptyColumn')}</li>
          )}
        </ol>
      </SortableContext>
      {canEdit && <AddCard boardId={boardId} columnId={column.id} />}
    </section>
  );
}

function ColumnTitle({ columnId, name, boardId, canEdit }: { columnId: string; name: string; boardId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const invalidate = () => qc.invalidateQueries({ queryKey: qk.board(boardId) });
  const rename = useMutation({ mutationFn: () => http.patch(`/columns/${columnId}`, { name: value.trim() }), onSettled: invalidate });
  const remove = useMutation({ mutationFn: () => http.del(`/columns/${columnId}`), onSuccess: invalidate });
  const save = () => {
    setEditing(false);
    if (value.trim() && value.trim() !== name) rename.mutate();
    else setValue(name);
  };
  if (editing)
    return (
      <input
        autoFocus
        className="input flex-1 py-1"
        value={value}
        maxLength={60}
        aria-label={t('board.columnName')}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
          if (e.key === 'Escape') {
            setValue(name);
            setEditing(false);
          }
        }}
      />
    );
  return (
    <>
      <h3
        className={`min-w-0 flex-1 truncate px-1 text-sm font-semibold text-slate-700 ${canEdit ? 'cursor-text' : ''}`}
        title={canEdit ? t('board.rename') : name}
        onClick={() => canEdit && setEditing(true)}
      >
        {name}
      </h3>
      {canEdit && (
        <button
          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          aria-label={`${t('board.deleteColumn')} ${name}`}
          title={t('board.deleteColumn')}
          onClick={() => window.confirm(t('board.deleteColumnConfirm', { name })) && remove.mutate()}
        >
          <Trash2 size={14} />
        </button>
      )}
    </>
  );
}

function SortableCard({ card, canEdit, onOpen }: { card: CardSummary; canEdit: boolean; onOpen: () => void }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: card.id, data: { type: 'card' }, disabled: !canEdit });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={isDragging ? 'opacity-30' : ''}>
      <CardTile
        card={card}
        {...attributes}
        {...listeners}
        // dnd-kit marks non-draggable items aria-disabled, but the card still opens for viewers.
        aria-disabled={false}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onOpen();
            return;
          }
          listeners?.onKeyDown?.(e);
        }}
      />
    </li>
  );
}

const PRIORITY_STYLES: Record<Priority, string> = {
  LOW: 'bg-slate-100 text-slate-600',
  MEDIUM: 'bg-sky-100 text-sky-700',
  HIGH: 'bg-amber-100 text-amber-800',
  URGENT: 'bg-rose-100 text-rose-700',
};

export function PriorityBadge({ priority }: { priority: Priority }) {
  const { t } = useTranslation();
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${PRIORITY_STYLES[priority]}`}>{t(`priority.${priority}`)}</span>;
}

function CardTile({ card, className = '', ...rest }: { card: CardSummary } & HTMLAttributes<HTMLDivElement>) {
  const { t } = useTranslation();
  const overdue = card.dueDate ? isOverdue(card.dueDate) : false;
  return (
    <div
      {...rest}
      data-testid="card"
      className={`card-surface cursor-pointer touch-manipulation p-3 text-sm transition select-none hover:border-indigo-300 focus-visible:outline-2 focus-visible:outline-indigo-500 ${className}`}
    >
      <p className="mb-2 font-medium break-words text-slate-800">{card.title}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <PriorityBadge priority={card.priority} />
        {card.dueDate && (
          <span className={`inline-flex items-center gap-1 ${overdue ? 'font-medium text-rose-600' : ''}`} title={overdue ? t('card.overdue') : t('card.dueDate')}>
            <Calendar size={12} /> {formatDueDate(card.dueDate)}
          </span>
        )}
        {card.hasDescription && <AlignLeft size={12} aria-label={t('card.description')} />}
        {card.attachmentCount > 0 && (
          <span className="inline-flex items-center gap-1" aria-label={t('attachments.title')}>
            <Paperclip size={12} /> {card.attachmentCount}
          </span>
        )}
        {card.commentCount > 0 && (
          <span className="inline-flex items-center gap-1" aria-label={t('card.comments')}>
            <MessageSquare size={12} /> {card.commentCount}
          </span>
        )}
        {card.assignee && (
          <span className="ml-auto">
            <Avatar name={card.assignee.name} size={22} />
          </span>
        )}
      </div>
    </div>
  );
}

function AddCard({ boardId, columnId }: { boardId: string; columnId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const create = useMutation({
    mutationFn: () => http.post(`/boards/${boardId}/cards`, { columnId, title: title.trim() }),
    onSuccess: () => {
      setTitle('');
      void qc.invalidateQueries({ queryKey: qk.board(boardId) });
    },
  });
  const submit = () => title.trim() && !create.isPending && create.mutate();
  if (!open)
    return (
      <button className="mx-2 mb-2 flex items-center gap-1 rounded-md px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-200" onClick={() => setOpen(true)}>
        <Plus size={16} /> {t('board.addCard')}
      </button>
    );
  return (
    <form
      className="px-2 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        autoFocus
        rows={2}
        maxLength={200}
        className="input resize-none"
        placeholder={t('board.cardTitle')}
        aria-label={t('board.cardTitle')}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if (e.key === 'Escape') setOpen(false);
        }}
      />
      <div className="mt-2 flex gap-2">
        <Button type="submit" size="sm" loading={create.isPending}>
          {t('board.addCard')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setTitle('');
          }}
        >
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function AddColumn({ boardId }: { boardId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => http.post(`/boards/${boardId}/columns`, { name: name.trim() }),
    onSuccess: () => {
      setName('');
      setOpen(false);
      void qc.invalidateQueries({ queryKey: qk.board(boardId) });
    },
  });
  if (!open)
    return (
      <button
        className="flex w-[85vw] max-w-[20rem] shrink-0 snap-center items-center gap-1 rounded-xl border-2 border-dashed border-slate-300 px-3 py-3 text-sm text-slate-600 hover:border-slate-400 hover:bg-slate-100 sm:w-72"
        onClick={() => setOpen(true)}
      >
        <Plus size={16} /> {t('board.addColumn')}
      </button>
    );
  return (
    <form
      className="w-[85vw] max-w-[20rem] shrink-0 rounded-xl bg-slate-100 p-2 sm:w-72"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) create.mutate();
      }}
    >
      <input
        autoFocus
        className="input"
        maxLength={60}
        placeholder={t('board.columnName')}
        aria-label={t('board.columnName')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      />
      <div className="mt-2 flex gap-2">
        <Button type="submit" size="sm" loading={create.isPending}>
          {t('board.addColumn')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}
