import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Button, Spinner } from '../components/ui';
import { http } from '../lib/api';
import { formatDateTime, formatDueDate } from '../lib/format';
import { qk, useMembers } from '../lib/queries';
import type { AuditItem, AuditPage as AuditPageData } from '../lib/types';
import { useWorkspaceCtx } from './WorkspaceLayout';

const CATEGORIES = ['workspace', 'member', 'invite', 'ownership', 'board', 'column', 'card', 'comment', 'attachment', 'webhook'] as const;

interface Filters {
  category: string;
  actorId: string;
  from: string;
  to: string;
}
const EMPTY: Filters = { category: '', actorId: '', from: '', to: '' };

function toQuery(f: Filters, cursor: string | null) {
  const p = new URLSearchParams({ limit: '30' });
  if (f.category) p.set('category', f.category);
  if (f.actorId) p.set('actorId', f.actorId);
  // Date inputs are local calendar days; send the matching UTC instants.
  if (f.from) p.set('from', new Date(`${f.from}T00:00:00`).toISOString());
  if (f.to) p.set('to', new Date(`${f.to}T23:59:59.999`).toISOString());
  if (cursor) p.set('cursor', cursor);
  return p.toString();
}

export function AuditPage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspaceCtx();
  // People who joined moments ago must be filterable, so do not trust a fresh-looking cache.
  const members = useMembers(workspace.id, { alwaysRefetch: true });
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const names = useMemo(() => Object.fromEntries((members.data ?? []).map((m) => [m.userId, m.name])), [members.data]);
  const q = useInfiniteQuery({
    queryKey: [...qk.audit(workspace.id), filters],
    queryFn: ({ pageParam }) => http.get<AuditPageData>(`/workspaces/${workspace.id}/audit?${toQuery(filters, pageParam)}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div>
      <div className="card-surface mb-4 grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto] lg:items-end">
        <label className="text-sm">
          <span className="label">{t('audit.category')}</span>
          <select className="input" value={filters.category} onChange={set('category')} aria-label={t('audit.category')}>
            <option value="">{t('audit.all')}</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`audit.categories.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="label">{t('audit.actor')}</span>
          <select className="input" value={filters.actorId} onChange={set('actorId')} aria-label={t('audit.actor')}>
            <option value="">{t('audit.all')}</option>
            {members.data?.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="label">{t('audit.from')}</span>
          <input type="date" className="input" value={filters.from} onChange={set('from')} />
        </label>
        <label className="text-sm">
          <span className="label">{t('audit.to')}</span>
          <input type="date" className="input" value={filters.to} onChange={set('to')} />
        </label>
        <Button variant="ghost" onClick={() => setFilters(EMPTY)}>
          {t('audit.reset')}
        </Button>
      </div>

      {q.isLoading ? (
        <Spinner />
      ) : !items.length ? (
        <div className="card-surface p-10 text-center text-slate-500">{t('audit.empty')}</div>
      ) : (
        <ol className="card-surface divide-y divide-slate-100" data-testid="audit-list">
          {items.map((item) => (
            <li key={item.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[11rem_12rem_1fr] sm:gap-4">
              <time className="text-slate-500" dateTime={item.createdAt}>
                {formatDateTime(item.createdAt)}
              </time>
              <span className="flex min-w-0 items-center gap-2">
                {item.actor ? <Avatar name={item.actor.name} size={20} /> : null}
                <span className="truncate font-medium">{item.actor?.name ?? t('audit.system')}</span>
              </span>
              <div className="min-w-0">
                <span className="font-medium text-slate-800">{t(`audit.actions.${item.action}`, { defaultValue: item.action })}</span>
                <AuditDetails item={item} names={names} />
                {item.ip && <span className="block text-xs text-slate-400">IP {item.ip}</span>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {q.hasNextPage && (
        <div className="mt-4 text-center">
          <Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {t('common.loadMore')}
          </Button>
        </div>
      )}
    </div>
  );
}

function AuditDetails({ item, names }: { item: AuditItem; names: Record<string, string> }) {
  const { t } = useTranslation();
  const m = (item.metadata ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v === null || v === undefined || v === '' ? '∅' : String(v));
  const person = (id: unknown) => (typeof id === 'string' ? (names[id] ?? `#${id.slice(0, 8)}`) : '∅');
  const value = (field: string, v: unknown) => {
    if (v === null || v === undefined) return '∅';
    if (field === 'priority') return t(`priority.${v}`);
    if (field === 'visibility') return t(`visibility.${v}`);
    if (field === 'assigneeId') return person(v);
    if (field === 'dueDate') return formatDueDate(String(v));
    return str(v);
  };

  const parts: string[] = [];
  const subject = m.title ?? m.name ?? m.cardTitle;
  if (subject) parts.push(`“${str(subject)}”`);
  if (item.action.startsWith('attachment.') && m.filename) parts.push(str(m.filename));
  if (item.action.startsWith('webhook.') && m.url) parts.push(str(m.url));
  if (item.action === 'webhook.redelivered' && m.event) parts.push(str(m.event));
  if (Array.isArray(m.overwritten) && m.overwritten.length) {
    parts.push(t('audit.overwrote', { names: (m.overwritten as { userId: string }[]).map((o) => person(o.userId)).join(', ') }));
  }
  if (m.viaApiToken) parts.push(t('audit.viaApiToken'));
  if (item.action === 'card.moved') parts.push(`${str(m.fromColumn)} → ${str(m.toColumn)}`);
  if (item.action === 'member.role_changed') parts.push(`${person(item.entityId)}: ${t(`roles.${m.from}`)} → ${t(`roles.${m.to}`)}`);
  if (item.action === 'member.removed') parts.push(person(item.entityId));
  if (item.action.startsWith('invite.') && m.role) parts.push(t(`roles.${m.role}`));
  if (item.action === 'ownership.transferred') parts.push(`${person(m.fromUserId)} → ${person(m.toUserId)}`);

  const changes = m.changes as Record<string, { from?: unknown; to?: unknown; changed?: boolean }> | undefined;
  return (
    <span className="block text-slate-600">
      {parts.join(' · ')}
      {changes && (
        <ul className="mt-0.5 text-xs text-slate-500">
          {Object.entries(changes).map(([field, c]) => (
            <li key={field}>
              {t(`audit.fields.${field}`, { defaultValue: field })}:{' '}
              {c.changed ? t('audit.changed') : `${value(field, c.from)} → ${value(field, c.to)}`}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
