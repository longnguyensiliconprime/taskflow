import { JwtService } from '@nestjs/jwt';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { Harness, type TestUser } from './helpers';

type Presence = { boardId: string; users: { id: string; name: string }[] };
type BoardEvent = { type: string; boardId: string; actor: { id: string; name: string } | null; data: Record<string, any> };

describe('Realtime (Socket.IO)', () => {
  let h: Harness;
  let t: Awaited<ReturnType<Harness['team']>>;
  let url: string;
  let boardId: string;
  let columnId: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    h = await Harness.create();
    await h.app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(h.app.getHttpServer().address() as AddressInfo).port}`;
    t = await h.team();
    const b = await h.board(t.owner, t.wsId);
    boardId = b.boardId;
    columnId = b.columns[0].id;
  });
  afterEach(() => {
    sockets.splice(0).forEach((s) => s.disconnect());
  });
  afterAll(() => h.close());

  const connect = (token: string | undefined) =>
    new Promise<Socket>((resolve, reject) => {
      const s = io(url, { path: '/api/socket.io', auth: token === undefined ? {} : { token }, transports: ['websocket'], reconnection: false, forceNew: true });
      sockets.push(s);
      s.once('connect', () => resolve(s));
      s.once('connect_error', (e) => reject(e));
    });
  const join = (s: Socket, id: string) => s.emitWithAck('board:join', { boardId: id }) as Promise<{ ok: boolean; code?: string }>;
  const next = <T>(s: Socket, event: string, match: (x: T) => boolean = () => true, ms = 2000) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
      const on = (x: T) => {
        if (!match(x)) return;
        clearTimeout(timer);
        s.off(event, on);
        resolve(x);
      };
      s.on(event, on);
    });
  const none = (s: Socket, event: string, ms = 300) =>
    new Promise<void>((resolve, reject) => {
      const on = (x: unknown) => reject(new Error(`unexpected ${event}: ${JSON.stringify(x)}`));
      s.on(event, on);
      setTimeout(() => {
        s.off(event, on);
        resolve();
      }, ms);
    });

  it('rejects connections without a valid access token, including API tokens', async () => {
    await expect(connect(undefined)).rejects.toThrow('UNAUTHENTICATED');
    await expect(connect('garbage')).rejects.toThrow('UNAUTHENTICATED');
    const api = (await h.as(t.member).post('/api/me/tokens', { name: 'x', scope: 'READ', expiresInDays: 1 }).expect(201)).body.token;
    await expect(connect(api)).rejects.toThrow('UNAUTHENTICATED');

    const u = await h.user('LoggedOut');
    await h.http().post('/api/auth/logout').set('Cookie', u.cookie).expect(204);
    await expect(connect(u.token)).rejects.toThrow('UNAUTHENTICATED');
  });

  it('only lets users join boards they can view', async () => {
    const priv = await h.board(t.owner, t.wsId, { visibility: 'PRIVATE' });
    const member = await connect(t.member.token);
    expect(await join(member, priv.boardId)).toEqual({ ok: false, code: 'BOARD_NOT_FOUND' });
    expect(await join(member, boardId)).toEqual({ ok: true });
    const outsider = await connect(t.outsider.token);
    expect(await join(outsider, boardId)).toEqual({ ok: false, code: 'BOARD_NOT_FOUND' });
    expect(await join(outsider, 'not-a-uuid')).toEqual({ ok: false, code: 'BOARD_NOT_FOUND' });
    const admin = await connect(t.admin.token);
    expect(await join(admin, priv.boardId)).toEqual({ ok: true });

    // Sockets that did not join (or were refused) receive nothing from the board.
    const silent = none(outsider, 'board:event');
    const silentPriv = none(member, 'board:event', 300);
    const got = next<BoardEvent>(admin, 'board:event', (e) => e.boardId === priv.boardId);
    await h.card(t.owner, priv.boardId, priv.columns[0].id, 'Private card');
    expect((await got).type).toBe('card.created');
    await silent;
    await silentPriv;
  });

  it('broadcasts presence and card events to everyone on the board', async () => {
    const a = await connect(t.member.token);
    const b = await connect(t.viewer.token);
    await join(a, boardId);
    const presence = next<Presence>(a, 'board:presence', (p) => p.users.length === 2);
    await join(b, boardId);
    expect((await presence).users.map((u) => u.id).sort()).toEqual([t.member.id, t.viewer.id].sort());

    const ev = next<BoardEvent>(b, 'board:event', (e) => e.type === 'card.created');
    const card = await h.card(t.member, boardId, columnId, 'Live');
    const e = await ev;
    expect(e).toMatchObject({ boardId, actor: { id: t.member.id, name: t.member.name }, data: { card: { id: card, title: 'Live' } } });

    const moved = next<BoardEvent>(b, 'board:event', (x) => x.type === 'card.moved');
    const target = (await h.as(t.member).get(`/api/boards/${boardId}`)).body.columns[1].id;
    await h.as(t.member).post(`/api/cards/${card}/move`, { columnId: target, index: 0 }).expect(200);
    expect((await moved).data.card.id).toBe(card);

    const left = next<Presence>(a, 'board:presence', (p) => p.users.length === 1);
    b.disconnect();
    expect((await left).users.map((u) => u.id)).toEqual([t.member.id]);
  });

  it('reports overwritten fields to the board (last writer wins)', async () => {
    const card = await h.card(t.member, boardId, columnId, 'Original');
    const { version } = (await h.as(t.member).get(`/api/cards/${card}`).expect(200)).body;
    const watcher = await connect(t.member.token);
    await join(watcher, boardId);

    await h.as(t.member).patch(`/api/cards/${card}`, { title: 'By member', baseVersion: version }).expect(200);
    const ev = next<BoardEvent>(watcher, 'board:event', (e) => e.type === 'card.updated' && e.actor?.id === t.member2.id);
    const res = await h.as(t.member2).patch(`/api/cards/${card}`, { title: 'By member2', baseVersion: version }).expect(200);
    expect(res.body.title).toBe('By member2');
    expect(res.body.overwritten).toEqual([{ field: 'title', userId: t.member.id }]);
    expect((await ev).data.overwritten).toEqual([{ field: 'title', userId: t.member.id }]);

    // Editing from the latest version overwrites nothing.
    const fresh = (await h.as(t.member).get(`/api/cards/${card}`).expect(200)).body.version;
    const ok = await h.as(t.member).patch(`/api/cards/${card}`, { title: 'Again', baseVersion: fresh }).expect(200);
    expect(ok.body.overwritten).toEqual([]);
  });

  it('removes sockets from rooms when access is lost', async () => {
    const u = await h.user('Leaver');
    await h.join(t.wsId, t.owner, u, 'MEMBER');
    const s = await connect(u.token);
    expect(await join(s, boardId)).toEqual({ ok: true });
    const lost = next<{ boardId: string }>(s, 'board:access_lost');
    await h.as(t.owner).del(`/api/workspaces/${t.wsId}/members/${u.id}`).expect(204);
    expect(await lost).toEqual({ boardId });
    const silent = none(s, 'board:event');
    await h.card(t.owner, boardId, columnId, 'After removal');
    await silent;

    // Board switched to private: members who are not the creator are dropped.
    const own = await h.board(t.admin, t.wsId);
    const m = await connect(t.member2.token);
    expect(await join(m, own.boardId)).toEqual({ ok: true });
    const lost2 = next<{ boardId: string }>(m, 'board:access_lost');
    await h.as(t.admin).patch(`/api/boards/${own.boardId}`, { visibility: 'PRIVATE' }).expect(200);
    expect(await lost2).toEqual({ boardId: own.boardId });
  });

  it('disconnects sockets whose session is revoked or whose token expires', async () => {
    const u = await h.user('Revoked');
    const second = await h.login(u);
    const s1 = await connect(u.token);
    const s2 = await connect(second.token);
    const expired = next(s1, 'auth:expired');
    const keep = none(s2, 'auth:expired', 500);
    await h.as({ token: second.token }).post('/api/me/sessions/revoke-others').expect(200);
    await expired;
    await keep;
    expect(s2.connected).toBe(true);

    const payload = h.app.get(JwtService).decode(second.token) as { sub: string; sid: string };
    const short = h.app.get(JwtService).sign({ sub: payload.sub, sid: payload.sid }, { expiresIn: 1 });
    const s3 = await connect(short);
    await next(s3, 'auth:expired', undefined, 3000);
  });
});
