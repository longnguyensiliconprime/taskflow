import { Harness, PASSWORD, type TestUser } from './helpers';

describe('Personal API tokens', () => {
  let h: Harness;
  let t: Awaited<ReturnType<Harness['team']>>;
  let boardId: string;
  let columnId: string;

  beforeAll(async () => {
    h = await Harness.create();
    t = await h.team();
    const b = await h.board(t.owner, t.wsId);
    boardId = b.boardId;
    columnId = b.columns[0].id;
  });
  afterAll(() => h.close());

  const createToken = async (u: TestUser, scope: 'READ' | 'WRITE', expiresInDays = 30) =>
    (await h.as(u).post('/api/me/tokens', { name: `${scope} token`, scope, expiresInDays }).expect(201)).body as { id: string; token: string; prefix: string };

  it('shows the token once, lists it without the secret, and authenticates REST calls', async () => {
    const tok = await createToken(t.member, 'READ');
    expect(tok.token).toMatch(/^tfp_/);
    expect(tok.token.startsWith(tok.prefix)).toBe(true);
    const list = await h.as(t.member).get('/api/me/tokens').expect(200);
    expect(list.body).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(tok.token);
    const stored = await h.prisma.apiToken.findUniqueOrThrow({ where: { id: tok.id } });
    expect(stored.tokenHash).not.toContain(tok.token);

    const ws = await h.as({ token: tok.token }).get('/api/workspaces').expect(200);
    expect(ws.body.map((w: { id: string }) => w.id)).toContain(t.wsId);
    await h.as({ token: tok.token }).get(`/api/boards/${boardId}`).expect(200);
  });

  it('read-only tokens cannot write', async () => {
    const tok = await createToken(t.member, 'READ');
    const r = await h.as({ token: tok.token }).post(`/api/boards/${boardId}/cards`, { columnId, title: 'via read token' }).expect(403);
    expect(r.body.code).toBe('TOKEN_READ_ONLY');
  });

  it('write tokens act with the owner role and audit records the token', async () => {
    const tok = await createToken(t.member, 'WRITE');
    const card = await h.as({ token: tok.token }).post(`/api/boards/${boardId}/cards`, { columnId, title: 'via token' }).expect(201);
    const entry = await h.prisma.auditLog.findFirstOrThrow({ where: { entityId: card.body.id, action: 'card.created' } });
    expect(entry.actorId).toBe(t.member.id);
    expect((entry.metadata as { viaApiToken?: string }).viaApiToken).toBe(tok.id);
  });

  it('never exceeds the current role: downgrades and removal apply immediately', async () => {
    const u = await h.user('Demoted');
    await h.join(t.wsId, t.owner, u, 'MEMBER');
    const tok = await createToken(u, 'WRITE');
    await h.as({ token: tok.token }).post(`/api/boards/${boardId}/cards`, { columnId, title: 'ok' }).expect(201);

    await h.as(t.admin).patch(`/api/workspaces/${t.wsId}/members/${u.id}`, { role: 'VIEWER' }).expect(200);
    await h.as({ token: tok.token }).post(`/api/boards/${boardId}/cards`, { columnId, title: 'no' }).expect(403);

    await h.as(t.admin).del(`/api/workspaces/${t.wsId}/members/${u.id}`).expect(204);
    await h.as({ token: tok.token }).get(`/api/boards/${boardId}`).expect(404);
  });

  it('a viewer-only user gets read tokens only; write scope is capped by role per workspace', async () => {
    const r = await h.as(t.viewer).post('/api/me/tokens', { name: 'w', scope: 'WRITE', expiresInDays: 7 }).expect(403);
    expect(r.body.code).toBe('WRITE_SCOPE_NOT_ALLOWED');
    await createToken(t.viewer, 'READ');

    // Viewer becomes Member elsewhere: write token allowed, but still read-only in the team workspace.
    const other = await h.as(t.outsider).post('/api/workspaces', { name: 'Other' }).expect(201);
    await h.join(other.body.id, t.outsider, t.viewer, 'MEMBER');
    const tok = await createToken(t.viewer, 'WRITE');
    await h.as({ token: tok.token }).post(`/api/boards/${boardId}/cards`, { columnId, title: 'nope' }).expect(403);
  });

  it('tokens cannot manage account security or other tokens', async () => {
    const tok = await createToken(t.member, 'WRITE');
    const as = h.as({ token: tok.token });
    for (const r of [
      await as.get('/api/me/tokens'),
      await as.post('/api/me/tokens', { name: 'x', scope: 'READ', expiresInDays: 1 }),
      await as.del(`/api/me/tokens/${tok.id}`),
      await as.post('/api/me/password', { currentPassword: 'x', newPassword: 'yyyyyyyy' }),
      await as.get('/api/me/sessions'),
      await as.post('/api/me/sessions/revoke-others'),
      await as.patch('/api/me', { name: 'Hacked' }),
    ]) {
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('API_TOKEN_NOT_ALLOWED');
    }
  });

  it('revoke: own tokens only; revoked and expired tokens stop working', async () => {
    const tok = await createToken(t.member, 'READ');
    const nf = await h.as(t.member2).del(`/api/me/tokens/${tok.id}`).expect(404);
    expect(nf.body.code).toBe('TOKEN_NOT_FOUND');
    await h.as({ token: tok.token }).get('/api/workspaces').expect(200);

    await h.as(t.member).del(`/api/me/tokens/${tok.id}`).expect(204);
    const r = await h.as({ token: tok.token }).get('/api/workspaces').expect(401);
    expect(r.body.code).toBe('INVALID_API_TOKEN');

    const exp = await createToken(t.member, 'READ');
    await h.prisma.apiToken.update({ where: { id: exp.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await h.as({ token: exp.token }).get('/api/workspaces').expect(401);
    await h.as({ token: 'tfp_forged' }).get('/api/workspaces').expect(401);

    const events = await h.as(t.member).get('/api/me/security-events').expect(200);
    expect(events.body.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['token.created', 'token.revoked']));
  });

  it('tokens cannot reach high-impact workspace routes or security history', async () => {
    const tok = await createToken(t.owner, 'WRITE');
    const as = h.as({ token: tok.token });
    for (const r of [
      await as.get(`/api/workspaces/${t.wsId}/webhooks`),
      await as.post(`/api/workspaces/${t.wsId}/webhooks`, { url: 'https://example.com/hook', events: ['card.created'] }),
      await as.get('/api/webhook-events'),
      await as.del(`/api/workspaces/${t.wsId}`, { confirmName: 'x' }),
      await as.post(`/api/workspaces/${t.wsId}/transfer-ownership`, { userId: t.admin.id }),
      await as.get('/api/me/security-events'),
    ]) {
      expect([r.status, r.body.code]).toEqual([403, 'API_TOKEN_NOT_ALLOWED']);
    }
  });

  it('changing or resetting the password revokes every API token', async () => {
    const u = await h.user('Rotator');
    await h.join(t.wsId, t.owner, u, 'MEMBER');
    const a = await createToken(u, 'WRITE');
    await h.as(u).post('/api/me/password', { currentPassword: PASSWORD, newPassword: 'changed-pass-1' }).expect(200);
    expect((await h.as({ token: a.token }).get('/api/workspaces').expect(401)).body.code).toBe('INVALID_API_TOKEN');

    const fresh = await h.login({ email: u.email }, 'changed-pass-1');
    const b = await createToken({ ...u, token: fresh.token }, 'READ');
    await h.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
    await h.http().post('/api/auth/reset-password').send({ token: h.mailToken(u.email, '/reset-password'), newPassword: 'reset-pass-123' }).expect(204);
    await h.as({ token: b.token }).get('/api/workspaces').expect(401);
    expect(await h.prisma.apiToken.count({ where: { userId: u.id, revokedAt: null } })).toBe(0);
  });

  it('validates name, scope and expiry', async () => {
    await h.as(t.member).post('/api/me/tokens', { name: '', scope: 'READ', expiresInDays: 7 }).expect(400);
    await h.as(t.member).post('/api/me/tokens', { name: 'x', scope: 'ADMIN', expiresInDays: 7 }).expect(400);
    await h.as(t.member).post('/api/me/tokens', { name: 'x', scope: 'READ', expiresInDays: 366 }).expect(400);
    await h.as(t.member).post('/api/me/tokens', { name: 'x', scope: 'READ' }).expect(400);
  });
});
