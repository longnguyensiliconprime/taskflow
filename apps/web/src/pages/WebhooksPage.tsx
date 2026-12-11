import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, Pencil, RotateCw, Send, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Modal, Section, Spinner } from '../components/ui';
import { http } from '../lib/api';
import { formatDateTime, relativeTime } from '../lib/format';
import { qk } from '../lib/queries';
import { atLeast } from '../lib/roles';
import { toast } from '../lib/toast';
import type { DeliveryPage, DeliveryStatus, Webhook, WebhookDelivery } from '../lib/types';
import { NotFound } from './NotFound';
import { useWorkspaceCtx } from './WorkspaceLayout';

export function WebhooksPage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspaceCtx();
  const qc = useQueryClient();
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [editing, setEditing] = useState<Webhook | 'new' | null>(null);
  const [history, setHistory] = useState<Webhook | null>(null);
  const admin = atLeast(workspace.role, 'ADMIN');
  const hooks = useQuery({ queryKey: qk.webhooks(workspace.id), queryFn: () => http.get<Webhook[]>(`/workspaces/${workspace.id}/webhooks`), enabled: admin });
  const refresh = () => qc.invalidateQueries({ queryKey: qk.webhooks(workspace.id) });
  const toggle = useMutation({ mutationFn: (w: Webhook) => http.patch(`/webhooks/${w.id}`, { active: !w.active }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => http.del(`/webhooks/${id}`), onSuccess: refresh });
  const rotate = useMutation({
    mutationFn: (id: string) => http.post<{ secret: string }>(`/webhooks/${id}/rotate-secret`),
    onSuccess: (r, id) => setSecret({ id, value: r.secret }),
  });
  const ping = useMutation({
    mutationFn: (id: string) => http.post<WebhookDelivery>(`/webhooks/${id}/ping`),
    onSuccess: (d) => {
      if (d.status === 'SUCCESS') toast.success(t('webhooks.pingOk', { status: d.responseStatus }));
      else if (d.status === 'FAILED') toast.error(t('webhooks.pingFailed', { error: d.error ?? '' }));
      else toast.info(t('webhooks.pingQueued'));
      void refresh();
      void qc.invalidateQueries({ queryKey: qk.deliveries(d.webhookId) });
    },
  });

  if (!admin) return <NotFound />;
  return (
    <div className="space-y-6">
      <Section
        title={t('webhooks.title')}
        actions={
          <Button size="sm" onClick={() => setEditing('new')}>
            {t('webhooks.add')}
          </Button>
        }
      >
        <p className="mb-4 text-sm text-slate-600">{t('webhooks.hint')}</p>
        {secret && <SecretBox secret={secret.value} onClose={() => setSecret(null)} />}
        {hooks.isLoading ? (
          <Spinner />
        ) : !hooks.data?.length ? (
          <p className="text-sm text-slate-500">{t('webhooks.empty')}</p>
        ) : (
          <ul className="divide-y divide-slate-100" data-testid="webhooks">
            {hooks.data.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-3 py-3 text-sm" data-testid="webhook">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs break-all text-slate-800">{w.url}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {w.events.length} {t('webhooks.eventsCount')} ·{' '}
                    {w.lastDelivery ? (
                      <>
                        <StatusIcon status={w.lastDelivery.status} /> {relativeTime(w.lastDelivery.createdAt)}
                      </>
                    ) : (
                      t('webhooks.neverDelivered')
                    )}
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={w.active} onChange={() => toggle.mutate(w)} aria-label={t('webhooks.active')} />
                  {w.active ? t('webhooks.active') : t('webhooks.inactive')}
                </label>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="secondary" onClick={() => ping.mutate(w.id)} loading={ping.isPending && ping.variables === w.id}>
                    <Send size={13} /> {t('webhooks.ping')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setHistory(w)}>
                    {t('webhooks.history')}
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={t('common.edit')} onClick={() => setEditing(w)}>
                    <Pencil size={13} />
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => window.confirm(t('webhooks.rotateConfirm')) && rotate.mutate(w.id)}>
                    <RotateCw size={13} /> {t('webhooks.rotate')}
                  </Button>
                  <Button size="sm" variant="ghost" className="text-rose-600" aria-label={t('common.delete')} onClick={() => window.confirm(t('webhooks.deleteConfirm')) && remove.mutate(w.id)}>
                    <Trash2 size={13} />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {editing && (
        <WebhookForm
          wsId={workspace.id}
          hook={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onCreated={(id, value) => setSecret({ id, value })}
        />
      )}
      {history && <DeliveriesModal hook={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function SecretBox({ secret, onClose }: { secret: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 p-3" data-testid="webhook-secret">
      <p className="mb-2 text-sm font-medium text-emerald-900">{t('webhooks.secretOnce')}</p>
      <div className="flex gap-2">
        <input readOnly value={secret} className="input font-mono text-xs" onFocus={(e) => e.target.select()} aria-label={t('webhooks.secret')} />
        <Button
          variant="secondary"
          onClick={() =>
            navigator.clipboard.writeText(secret).then(
              () => setCopied(true),
              () => undefined,
            )
          }
        >
          {copied ? t('common.copied') : t('common.copy')}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
      <p className="mt-2 text-xs text-emerald-900">{t('webhooks.verifyHint')}</p>
    </div>
  );
}

function WebhookForm({ wsId, hook, onClose, onCreated }: { wsId: string; hook: Webhook | null; onClose: () => void; onCreated: (id: string, secret: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const events = useQuery({ queryKey: ['webhook-events'], queryFn: () => http.get<string[]>('/webhook-events'), staleTime: Infinity });
  const [url, setUrl] = useState(hook?.url ?? '');
  const [selected, setSelected] = useState<string[]>(hook?.events ?? ['card.created', 'card.updated', 'card.moved']);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      hook ? http.patch<Webhook>(`/webhooks/${hook.id}`, { url: url.trim(), events: selected }) : http.post<Webhook & { secret: string }>(`/workspaces/${wsId}/webhooks`, { url: url.trim(), events: selected }),
    onSuccess: (r) => {
      if (!hook) onCreated(r.id, (r as Webhook & { secret: string }).secret);
      void qc.invalidateQueries({ queryKey: qk.webhooks(wsId) });
      onClose();
    },
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const u = new URL(url.trim());
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
    } catch {
      setError(t('errors.WEBHOOK_URL_INVALID'));
      return;
    }
    if (!selected.length) {
      setError(t('errors.WEBHOOK_EVENTS_INVALID'));
      return;
    }
    setError(null);
    save.mutate();
  };
  const groups = Object.entries(
    (events.data ?? []).reduce<Record<string, string[]>>((acc, e) => {
      (acc[e.split('.')[0]] ??= []).push(e);
      return acc;
    }, {}),
  );
  return (
    <Modal open onClose={onClose} title={hook ? t('webhooks.edit') : t('webhooks.add')} wide>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label={t('webhooks.url')} htmlFor="wh-url" hint={t('webhooks.urlHint')}>
          <input id="wh-url" className="input font-mono text-sm" placeholder="https://example.com/hooks/taskflow" value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <fieldset>
          <legend className="label">{t('webhooks.events')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {groups.map(([group, list]) => (
              <div key={group} className="rounded-md border border-slate-200 p-2">
                <p className="mb-1 text-xs font-semibold text-slate-500 uppercase">{t(`audit.categories.${group}`, { defaultValue: group })}</p>
                {list.map((e) => (
                  <label key={e} className="flex items-center gap-2 py-0.5 text-sm">
                    <input
                      type="checkbox"
                      checked={selected.includes(e)}
                      onChange={(ev) => setSelected((s) => (ev.target.checked ? [...s, e] : s.filter((x) => x !== e)))}
                    />
                    <span>{t(`webhooks.eventNames.${e.replace('.', '_')}`, { defaultValue: e })}</span>
                    <code className="ml-auto text-[11px] text-slate-400">{e}</code>
                  </label>
                ))}
              </div>
            ))}
          </div>
        </fieldset>
        {error && <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function StatusIcon({ status }: { status: DeliveryStatus }) {
  const { t } = useTranslation();
  const label = t(`webhooks.status.${status}`);
  if (status === 'SUCCESS') return <CheckCircle2 size={14} className="inline text-emerald-600" aria-label={label} />;
  if (status === 'FAILED') return <XCircle size={14} className="inline text-rose-600" aria-label={label} />;
  return <CircleDashed size={14} className="inline text-slate-400" aria-label={label} />;
}

function DeliveriesModal({ hook, onClose }: { hook: Webhook; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const q = useInfiniteQuery({
    queryKey: qk.deliveries(hook.id),
    queryFn: ({ pageParam }) => http.get<DeliveryPage>(`/webhooks/${hook.id}/deliveries${pageParam ? `?cursor=${pageParam}` : ''}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: 5000,
  });
  const redeliver = useMutation({
    mutationFn: (id: string) => http.post<WebhookDelivery>(`/webhook-deliveries/${id}/redeliver`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.deliveries(hook.id) }),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Modal open wide onClose={onClose} title={t('webhooks.history')}>
      <p className="mb-3 font-mono text-xs break-all text-slate-500">{hook.url}</p>
      {q.isLoading ? (
        <Spinner />
      ) : !items.length ? (
        <p className="text-sm text-slate-500">{t('webhooks.noDeliveries')}</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm" data-testid="deliveries">
          {items.map((d) => (
            <li key={d.id} className="py-2" data-testid="delivery">
              <div className="flex flex-wrap items-center gap-2">
                <StatusIcon status={d.status} />
                <span className="font-medium">{d.event}</span>
                <span className="text-xs text-slate-500">
                  {t(`webhooks.status.${d.status}`)} · HTTP {d.responseStatus ?? '—'} · {t('webhooks.attempts', { count: d.attempts })}
                  {d.durationMs !== null ? ` · ${d.durationMs} ms` : ''}
                  {d.redeliveryOf ? ` · ${t('webhooks.redelivery')}` : ''}
                </span>
                <time className="ml-auto text-xs text-slate-500" dateTime={d.createdAt}>
                  {formatDateTime(d.createdAt)}
                </time>
                <Button size="sm" variant="ghost" onClick={() => setOpen(open === d.id ? null : d.id)}>
                  {t('webhooks.payload')}
                </Button>
                <Button size="sm" variant="secondary" loading={redeliver.isPending && redeliver.variables === d.id} onClick={() => redeliver.mutate(d.id)}>
                  {t('webhooks.redeliver')}
                </Button>
              </div>
              {d.error && <p className="mt-1 text-xs text-rose-700">{d.error}</p>}
              {open === d.id && <pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{JSON.stringify(d.payload, null, 2)}</pre>}
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <div className="mt-3 text-center">
          <Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {t('common.loadMore')}
          </Button>
        </div>
      )}
    </Modal>
  );
}
