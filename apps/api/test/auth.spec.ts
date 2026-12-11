import { Harness, PASSWORD, refreshCookie } from './helpers';

describe('Auth & sessions', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await Harness.create();
  });
  afterAll(() => h.close());

  it('registers with an httpOnly strict refresh cookie and returns the profile', async () => {
    const res = await h.http().post('/api/auth/register').send({ email: 'A@Example.com', name: ' An ', password: PASSWORD }).expect(201);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).join(';');
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/auth/);
    expect(res.body.user).toMatchObject({ email: 'a@example.com', name: 'An' });
    expect(res.body.user.passwordHash).toBeUndefined();
    await h.as({ token: res.body.accessToken }).get('/api/me').expect(200);
  });

  it('rejects duplicate emails, weak passwords and unknown fields', async () => {
    const u = await h.user('Dup');
    const dup = await h.http().post('/api/auth/register').send({ email: u.email.toUpperCase(), name: 'X', password: PASSWORD }).expect(409);
    expect(dup.body.code).toBe('EMAIL_TAKEN');
    await h.http().post('/api/auth/register').send({ email: 'weak@test.dev', name: 'W', password: 'short' }).expect(400);
    await h.http().post('/api/auth/register').send({ email: 'x@test.dev', name: 'W', password: PASSWORD, role: 'OWNER' }).expect(400);
  });

  it('requires authentication on protected routes', async () => {
    const res = await h.http().get('/api/workspaces').expect(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
    await h.as({ token: 'garbage' }).get('/api/me').expect(401);
  });

  it('rejects a wrong password with a generic error and records the failure', async () => {
    const u = await h.user('Wrong');
    const res = await h.http().post('/api/auth/login').send({ email: u.email, password: 'nope-nope-nope' }).expect(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
    const unknown = await h.http().post('/api/auth/login').send({ email: 'ghost@test.dev', password: PASSWORD }).expect(401);
    expect(unknown.body.code).toBe('INVALID_CREDENTIALS');
    const failures = await h.prisma.auditLog.count({ where: { action: 'auth.login_failed', actorId: u.id } });
    expect(failures).toBe(1);
  });

  it('rotates refresh tokens and revokes the session when an old token is replayed', async () => {
    const u = await h.user('Rotate');
    const r1 = await h.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(200);
    const c1 = refreshCookie(r1);
    expect(c1).not.toBe(u.cookie);
    const r2 = await h.http().post('/api/auth/refresh').set('Cookie', c1).expect(200);
    const c2 = refreshCookie(r2);

    // The original token is two rotations old: treat as theft.
    const replay = await h.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(401);
    expect(replay.body.code).toBe('SESSION_REVOKED');
    await h.http().post('/api/auth/refresh').set('Cookie', c2).expect(401);
    await h.as({ token: r2.body.accessToken }).get('/api/me').expect(401);
    expect(await h.prisma.auditLog.count({ where: { action: 'auth.refresh_token_reuse', actorId: u.id } })).toBe(1);
  });

  it('logout revokes the session', async () => {
    const u = await h.user('Logout');
    await h.http().post('/api/auth/logout').set('Cookie', u.cookie).expect(204);
    await h.http().post('/api/auth/refresh').set('Cookie', u.cookie).expect(401);
    await h.as(u).get('/api/me').expect(401);
  });

  it('changing the password signs out other sessions but keeps the current one', async () => {
    const u = await h.user('Pw');
    const other = await h.login(u);
    const bad = await h.as(u).post('/api/me/password', { currentPassword: 'wrong-password', newPassword: 'NewPassword456' }).expect(400);
    expect(bad.body.code).toBe('INVALID_CURRENT_PASSWORD');
    const ok = await h.as(u).post('/api/me/password', { currentPassword: PASSWORD, newPassword: 'NewPassword456' }).expect(200);
    expect(ok.body.revokedSessions).toBe(1);
    await h.as(other).get('/api/me').expect(401);
    await h.as(u).get('/api/me').expect(200);
    await h.http().post('/api/auth/login').send({ email: u.email, password: PASSWORD }).expect(401);
    await h.login(u, 'NewPassword456');
  });

  it('lists sessions and revokes a specific one or all others', async () => {
    const u = await h.user('Sess');
    const second = await h.login(u);
    const third = await h.login(u);
    const list = await h.as(u).get('/api/me/sessions').expect(200);
    expect(list.body).toHaveLength(3);
    expect(list.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);

    const secondId = second.cookie.split('=')[1].split('.')[0];
    await h.as(u).del(`/api/me/sessions/${secondId}`).expect(204);
    await h.as(second).get('/api/me').expect(401);

    const r = await h.as(u).post('/api/me/sessions/revoke-others').expect(200);
    expect(r.body.revoked).toBe(1);
    await h.as(third).get('/api/me').expect(401);
    await h.as(u).get('/api/me').expect(200);
  });

  it('cannot revoke another user’s session', async () => {
    const a = await h.user('SA');
    const b = await h.user('SB');
    const bSession = b.cookie.split('=')[1].split('.')[0];
    await h.as(a).del(`/api/me/sessions/${bSession}`).expect(404);
    await h.as(b).get('/api/me').expect(200);
  });

  it('shows the user their own security events', async () => {
    const u = await h.user('Sec');
    await h.http().post('/api/auth/login').send({ email: u.email, password: 'bad-password' }).expect(401);
    const res = await h.as(u).get('/api/me/security-events').expect(200);
    const actions = res.body.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.register', 'auth.login', 'auth.login_failed']));
  });
});
