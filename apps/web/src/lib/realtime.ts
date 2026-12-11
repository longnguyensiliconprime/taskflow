import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { i18n } from '../i18n';
import { ApiError, http, refreshSession, session } from './api';
import { qk } from './queries';
import { toast } from './toast';
import type { BoardDetail, Overwrite, Ref } from './types';

export type RealtimeStatus = 'connecting' | 'online' | 'offline';

interface BoardEvent {
  type: string;
  boardId: string;
  actor: Ref | null;
  data: {
    card?: { id: string; title: string };
    cardId?: string;
    overwritten?: Overwrite[];
    fields?: string[];
  };
}

const fieldLabel = (f: string) => i18n.t(f === 'position' ? 'realtime.fields.position' : `audit.fields.${f}`, { defaultValue: f });

/**
 * Keeps one board in sync over Socket.IO. Events only say what changed; the
 * client refetches through REST, so permission checks stay on the server.
 * After a reconnect the whole board is refetched to catch missed events.
 */
export function useBoardRealtime(boardId: string, me: string, onAccessLost: (reason: 'deleted' | 'lost') => void) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  const [presence, setPresence] = useState<Ref[]>([]);
  const lost = useRef(onAccessLost);
  lost.current = onAccessLost;

  useEffect(() => {
    let closed = false;
    let joinedOnce = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const socket = io({
      path: '/api/socket.io',
      transports: ['websocket'],
      auth: (cb) => cb({ token: session.token() }),
      reconnectionDelayMax: 10_000,
    });

    // The server refuses or drops sockets with an expired token; get a new one and dial again.
    const reauth = (attempt = 0) => {
      if (closed) return;
      clearTimeout(retry);
      retry = setTimeout(
        () => {
          refreshSession()
            .then(() => !closed && socket.connect())
            .catch((e) => {
              // The session itself is gone (signed out elsewhere, password reset): let the app sign out.
              if (e instanceof ApiError && e.status === 401) void http.get('/me').catch(() => undefined);
              else reauth(Math.min(attempt + 1, 5));
            });
        },
        attempt === 0 ? 0 : 2 ** attempt * 1000,
      );
    };

    socket.on('connect', async () => {
      const r = (await socket.emitWithAck('board:join', { boardId }).catch(() => ({ ok: false }))) as { ok: boolean };
      if (closed) return;
      if (!r.ok) {
        lost.current('lost');
        return;
      }
      setStatus('online');
      if (joinedOnce) {
        void qc.invalidateQueries({ queryKey: qk.board(boardId) });
        void qc.invalidateQueries({ queryKey: ['card'] });
      }
      joinedOnce = true;
    });
    socket.on('disconnect', (reason) => {
      if (closed) return;
      setStatus('offline');
      setPresence([]);
      if (reason === 'io server disconnect') reauth();
    });
    socket.on('connect_error', () => {
      if (closed) return;
      setStatus('offline');
      if (!socket.active) reauth();
    });
    socket.on('board:presence', (p: { boardId: string; users: Ref[] }) => {
      if (p.boardId === boardId) setPresence(p.users);
    });
    socket.on('board:access_lost', (p: { boardId: string }) => {
      if (p.boardId === boardId) lost.current('lost');
    });
    socket.on('board:event', (e: BoardEvent) => {
      if (e.boardId !== boardId) return;
      if (e.type === 'board.deleted') {
        lost.current('deleted');
        return;
      }
      void qc.invalidateQueries({ queryKey: qk.board(boardId) });
      const cardId = e.data.card?.id ?? e.data.cardId;
      if (cardId) void qc.invalidateQueries({ queryKey: qk.card(cardId) });
      if (e.type.startsWith('card.')) void qc.invalidateQueries({ queryKey: qk.archived(boardId) });

      const mine = (e.data.overwritten ?? []).filter((o) => o.userId === me);
      if (mine.length && e.actor && e.actor.id !== me) {
        toast.info(
          i18n.t('realtime.overwrittenByOther', {
            name: e.actor.name,
            card: e.data.card?.title ?? '',
            fields: mine.map((o) => fieldLabel(o.field)).join(', '),
          }),
        );
      }
    });

    return () => {
      closed = true;
      clearTimeout(retry);
      socket.disconnect();
    };
  }, [boardId, me, qc]);

  return { status, presence };
}

/** Message for the person whose save replaced someone else's newer change. */
export function overwriteNotice(overwritten: Overwrite[] | undefined, board: BoardDetail | undefined) {
  if (!overwritten?.length) return;
  const names = [...new Set(overwritten.map((o) => board?.assignees.find((a) => a.id === o.userId)?.name ?? i18n.t('realtime.someone')))];
  toast.info(i18n.t('realtime.youOverwrote', { names: names.join(', '), fields: [...new Set(overwritten.map((o) => fieldLabel(o.field)))].join(', ') }));
}
