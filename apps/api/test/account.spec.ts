import { Harness, PASSWORD } from './helpers';

describe('Account recovery & protection', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await Harness.create();
  });
  afterAll(() => h.close());

  describe('email verification', () => {
    it('new accounts start unverified and cannot write until verified', async () => {
      const u = await h.user('Fresh', { verified: false });
      const me = await h.as(u).get('/api/me').expect(200);
      expect(me.body.emailVerified).toBe(false);

      const blocked = await h.as(u).post('/api/workspaces', { name: 'X' }).expect(403);
      expect(blocked.body.code).toBe('EMAIL_NOT_VERIFIED');
      await h.as(u).post('/api/me/tokens', { name: 't', scope: 'READ', expiresInDays: 7 }).expect(403);

      const owner = await h.user('Inviter');
      const ws = await h.as(owner).post('/api/workspaces', { name: 'W' }).expect(201);
      const inv = await h.as(owner).post(`/api/workspaces/${ws.body.id}/invites`, { role: 'MEMBER' }).expect(201);
      const acc = await h.as(u).post(`/api/invites/${inv.body.token}/accept`).expect(403);
      expect(acc.body.code).toBe('EMAIL_NOT_VERIFIED');

      const token = h.mailToken(u.email, '/verify-email');
      await h.http().post('/api/auth/verify-email').send({ token }).expect(204);
      expect((await h.as(u).get('/api/me').expect(200)).body.emailVerified).toBe(true);
      await h.as(u).post('/api/workspaces', { name: 'Mine' }).expect(201);
      await h.as(u).post(`/api/invites/${inv.body.token}/accept`).expect(200);

      const actions = (await h.prisma.auditLog.findMany({ where: { actorId: u.id } })).map((a) => a.action);
      expect(actions).toContain('auth.email_verified');
    });

    it('verification tokens are single use and type-bound', async () => {
      const u = await h.user('Once', { verified: false });
      const token = h.mailToken(u.email, '/verify-email');
      await h.http().post('/api/auth/verify-email').send({ token }).expect(204);
      const again = await h.http().post('/api/auth/verify-email').send({ token }).expect(400);
      expect(again.body.code).toBe('INVALID_OR_EXPIRED_TOKEN');

      // A reset token cannot be used to verify an email, and vice versa.
      await h.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      const reset = h.mailToken(u.email, '/reset-password');
      await h.http().post('/api/auth/verify-email').send({ token: reset }).expect(400);
      await h.http().post('/api/auth/verify-email').send({ token: 'nope' }).expect(400);
    });

    it('resend issues a new link, invalidates the old one and enforces a cooldown', async () => {
      const u = await h.user('Resend', { verified: false });
      const first = h.mailToken(u.email, '/verify-email');
      const soon = await h.as(u).post('/api/me/verify-email/resend').expect(400);
      expect(soon.body.code).toBe('RESEND_TOO_SOON');

      await h.prisma.emailToken.updateMany({ where: { userId: u.id }, data: { createdAt: new Date(Date.now() - 120_000) } });
      await h.as(u).post('/api/me/verify-email/resend').expect(204);
      const second = h.mailToken(u.email, '/verify-email');
      expect(second).not.toBe(first);
      await h.http().post('/api/auth/verify-email').send({ token: first }).expect(400);
      await h.http().post('/api/auth/verify-email').send({ token: second }).expect(204);
      const done = await h.as(u).post('/api/me/verify-email/resend').expect(409);
      expect(done.body.code).toBe('ALREADY_VERIFIED');
    });

    it('resend requires a signed-in session, not an API token', async () => {
      await h.http().post('/api/me/verify-email/resend').expect(401);
      const u = await h.user('Tokened');
      const tok = (await h.as(u).post('/api/me/tokens', { name: 't', scope: 'READ', expiresInDays: 1 }).expect(201)).body.token;
      const r = await h.as({ token: tok }).post('/api/me/verify-email/resend').expect(403);
      expect(r.body.code).toBe('API_TOKEN_NOT_ALLOWED');
    });

    it('rejects expired verification links', async () => {
      const u = await h.user('Late', { verified: false });
      const token = h.mailToken(u.email, '/verify-email');
      await h.prisma.emailToken.updateMany({ where: { userId: u.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await h.http().post('/api/auth/verify-email').send({ token }).expect(400);
    });
  });

  describe('forgot / reset password', () => {
    it('answers the same for unknown emails and sends nothing', async () => {
      const before = h.mail().outbox.length;
      await h.http().post('/api/auth/forgot-password').send({ email: 'nobody@test.dev' }).expect(204);
      expect(h.mail().outbox.length).toBe(before);
    });

    it('resets with a single-use link and signs out every session', async () => {
      const u = await h.user('Forgetful');
      const second = await h.login(u);
      await h.http().post('/api/auth/forgot-password').send({ email: u.email.toUpperCase() }).expect(204);
      const token = h.mailToken(u.email, '/reset-password');
      expect(h.mail().outbox.at(-1)!.text).toContain('http://app.test/reset-password?token=');

      await h.http().post('/api/auth/reset-password').send({ token, newPassword: 'short' }).expect(400);
      await h.http().post('/api/auth/reset-password').send({ token, newPassword: 'brand-new-pass-1' }).expect(204);
      await h.http().post('/api/auth/reset-password').send({ token, newPassword: 'another-pass-22' }).expect(400);

      await h.as(u).get('/api/me').expect(401);
      await h.as(second).get('/api/me').expect(401);
      await h.http().post('/api/auth/refresh').set('Cookie', second.cookie).expect(401);
      await h.http().post('/api/auth/login').send({ email: u.email, password: PASSWORD }).expect(401);
      await h.http().post('/api/auth/login').send({ email: u.email, password: 'brand-new-pass-1' }).expect(200);

      const actions = (await h.prisma.auditLog.findMany({ where: { actorId: u.id } })).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['auth.password_reset_requested', 'auth.password_reset']));
    });

    it('a newer reset link invalidates older ones, and expired links fail', async () => {
      const u = await h.user('Twice');
      await h.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      const old = h.mailToken(u.email, '/reset-password');
      await h.prisma.emailToken.updateMany({ where: { userId: u.id }, data: { createdAt: new Date(Date.now() - 120_000) } });
      await h.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      const fresh = h.mailToken(u.email, '/reset-password');
      await h.http().post('/api/auth/reset-password').send({ token: old, newPassword: 'whatever-123' }).expect(400);
      await h.prisma.emailToken.updateMany({ where: { userId: u.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1) } });
      await h.http().post('/api/auth/reset-password').send({ token: fresh, newPassword: 'whatever-123' }).expect(400);
    });
    it('repeated requests within the cooldown send nothing and keep the first link valid', async () => {
      const u = await h.user('Flooded');
      await h.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      const first = h.mailToken(u.email, '/reset-password');
      const sent = h.mail().outbox.filter((m) => m.to === u.email).length;
      for (let i = 0; i < 3; i++) await h.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      expect(h.mail().outbox.filter((m) => m.to === u.email)).toHaveLength(sent);
      await h.http().post('/api/auth/reset-password').send({ token: first, newPassword: 'still-valid-1' }).expect(204);
    });
  });

  describe('login lockout', () => {
    it('concurrent guesses cannot exceed the attempt limit', async () => {
      const u = await h.user('Raced');
      const results = await Promise.all(
        Array.from({ length: 12 }, () => h.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-pass' })),
      );
      const statuses = results.map((r) => r.status);
      expect(statuses.filter((s) => s === 401)).toHaveLength(5);
      expect(statuses.filter((s) => s === 423)).toHaveLength(7);
      await h.http().post('/api/auth/login').send({ email: u.email, password: PASSWORD }).expect(423);
    });
    it('locks after repeated failures, notifies, and unlocks after the window', async () => {
      const u = await h.user('Target');
      for (let i = 0; i < 4; i++) await h.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-pass' }).expect(401);
      await h.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-pass' }).expect(401);

      const locked = await h.http().post('/api/auth/login').send({ email: u.email, password: PASSWORD }).expect(423);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
      expect(locked.body.retryAfter).toBeGreaterThan(0);
      expect(h.mail().outbox.at(-1)!.to).toBe(u.email);

      const security = await h.as(u).get('/api/me/security-events').expect(200);
      expect(security.body.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['auth.account_locked', 'auth.login_blocked']));

      await h.prisma.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
      await h.http().post('/api/auth/login').send({ email: u.email, password: PASSWORD }).expect(200);
      const row = await h.prisma.user.findUniqueOrThrow({ where: { id: u.id } });
      expect(row.failedLoginCount).toBe(0);
      expect(row.lockedUntil).toBeNull();
    });

    it('a successful login resets the failure counter', async () => {
      const u = await h.user('Clumsy');
      for (let i = 0; i < 4; i++) await h.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-pass' }).expect(401);
      await h.login(u);
      for (let i = 0; i < 4; i++) await h.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-pass' }).expect(401);
      await h.login(u);
    });

    it('resetting the password lifts a lock', async () => {
      const u = await h.user('Locked');
      for (let i = 0; i < 5; i++) await h.http().post('/api/auth/login').send({ email: u.email, password: 'wrong-pass' });
      await h.http().post('/api/auth/login').send({ email: u.email, password: PASSWORD }).expect(423);
      await h.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(204);
      await h.http().post('/api/auth/reset-password').send({ token: h.mailToken(u.email, '/reset-password'), newPassword: 'unlocked-pass-1' }).expect(204);
      await h.http().post('/api/auth/login').send({ email: u.email, password: 'unlocked-pass-1' }).expect(200);
    });
  });
});
