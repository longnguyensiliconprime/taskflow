import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Role } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { MailService } from '../src/mail/mail.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { configureApp } from '../src/setup';

export const PASSWORD = 'Password123';

export interface TestUser {
  id: string;
  email: string;
  name: string;
  token: string;
  cookie: string;
}

let seq = 0;

export function refreshCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const c = raw?.find((x) => x.startsWith('tf_refresh='));
  if (!c) throw new Error('no refresh cookie in response');
  return c.split(';')[0];
}

export class Harness {
  app: INestApplication;
  prisma: PrismaService;

  static async create() {
    const h = new Harness();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    h.app = mod.createNestApplication({ logger: false });
    configureApp(h.app);
    await h.app.init();
    h.prisma = h.app.get(PrismaService);
    await h.reset();
    return h;
  }

  async close() {
    await this.app.close();
  }

  async reset() {
    await this.prisma.$executeRawUnsafe(
      'TRUNCATE "WebhookDelivery","Webhook","ApiToken","EmailToken","Attachment","AuditLog","Comment","Card","Column","Board","Invite","Membership","Session","Workspace","User" CASCADE',
    );
  }

  http() {
    return request(this.app.getHttpServer());
  }

  as(u: Pick<TestUser, 'token'>) {
    const s = this.app.getHttpServer();
    const auth = (t: request.Test) => t.set('Authorization', `Bearer ${u.token}`);
    return {
      get: (url: string) => auth(request(s).get(url)),
      post: (url: string, body: object = {}) => auth(request(s).post(url)).send(body),
      patch: (url: string, body: object = {}) => auth(request(s).patch(url)).send(body),
      del: (url: string, body: object = {}) => auth(request(s).delete(url)).send(body),
    };
  }

  mail() {
    return this.app.get(MailService);
  }

  /** Token from the most recent email sent to `to` whose link contains `path`. */
  mailToken(to: string, path: '/verify-email' | '/reset-password') {
    const m = [...this.mail().outbox].reverse().find((x) => x.to === to && x.text.includes(path));
    const token = m?.text.match(new RegExp(`${path}\\?token=([\\w-]+)`))?.[1];
    if (!token) throw new Error(`no ${path} email for ${to}`);
    return token;
  }

  async user(name: string, opts: { verified?: boolean } = {}): Promise<TestUser> {
    const email = `${name.toLowerCase()}-${++seq}-${Date.now()}@test.dev`;
    const res = await this.http().post('/api/auth/register').send({ email, name, password: PASSWORD }).expect(201);
    if (opts.verified !== false) {
      await this.http().post('/api/auth/verify-email').send({ token: this.mailToken(email, '/verify-email') }).expect(204);
    }
    return { id: res.body.user.id, email, name, token: res.body.accessToken, cookie: refreshCookie(res) };
  }

  async login(u: Pick<TestUser, 'email'>, password = PASSWORD) {
    const res = await this.http().post('/api/auth/login').send({ email: u.email, password }).expect(200);
    return { token: res.body.accessToken as string, cookie: refreshCookie(res) };
  }

  async join(wsId: string, by: TestUser, who: TestUser, role: Exclude<Role, 'OWNER'>) {
    const inv = await this.as(by).post(`/api/workspaces/${wsId}/invites`, { role }).expect(201);
    await this.as(who).post(`/api/invites/${inv.body.token}/accept`).expect(200);
  }

  /** Workspace with one user per role plus an outsider. */
  async team() {
    const [owner, admin, member, member2, viewer, outsider] = await Promise.all(
      ['Owner', 'Admin', 'Member', 'Member2', 'Viewer', 'Outsider'].map((n) => this.user(n)),
    );
    const ws = await this.as(owner).post('/api/workspaces', { name: 'Team' }).expect(201);
    const wsId: string = ws.body.id;
    await this.join(wsId, owner, admin, 'ADMIN');
    await this.join(wsId, owner, member, 'MEMBER');
    await this.join(wsId, owner, member2, 'MEMBER');
    await this.join(wsId, owner, viewer, 'VIEWER');
    return { wsId, owner, admin, member, member2, viewer, outsider };
  }

  async board(by: TestUser, wsId: string, opts: { visibility?: 'PRIVATE' | 'WORKSPACE'; columns?: string[] } = {}) {
    const res = await this.as(by)
      .post(`/api/workspaces/${wsId}/boards`, { name: 'Board', visibility: opts.visibility ?? 'WORKSPACE', columns: opts.columns ?? ['Todo', 'Doing', 'Done'] })
      .expect(201);
    const detail = await this.as(by).get(`/api/boards/${res.body.id}`).expect(200);
    return { boardId: res.body.id as string, columns: detail.body.columns as { id: string; name: string }[] };
  }

  async card(by: TestUser, boardId: string, columnId: string, title = 'Card') {
    const res = await this.as(by).post(`/api/boards/${boardId}/cards`, { columnId, title }).expect(201);
    return res.body.id as string;
  }

  auditActions(wsId: string) {
    return this.prisma.auditLog.findMany({ where: { workspaceId: wsId }, orderBy: { createdAt: 'asc' } }).then((r) => r.map((x) => x.action));
  }
}
