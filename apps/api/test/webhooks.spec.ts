import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isBlockedAddress, postJson, validateWebhookUrl } from '../src/webhooks/net';
import { WebhooksService } from '../src/webhooks/webhooks.service';
import { Harness } from './helpers';

interface Received {
  headers: IncomingMessage['headers'];
  body: string;
}

/** Local receiver whose response status can be changed per test. */
class Receiver {
  server: Server;
  received: Received[] = [];
  status = 200;
  url = '';

  async start() {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        this.received.push({ headers: req.headers, body });
        if (this.status === 302) res.writeHead(302, { Location: 'http://example.com/' });
        else res.writeHead(this.status);
        res.end('ok');
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/hook`;
  }

  close() {
    return new Promise((r) => this.server.close(r));
  }
}

const verify = (secret: string, r: Received) => {
  const m = String(r.headers['x-taskflow-signature']).match(/^t=(\d+),v1=([0-9a-f]{64})$/);
  if (!m) return false;
  return createHmac('sha256', secret).update(`${m[1]}.${r.body}`).digest('hex') === m[2];
};

describe('Webhooks', () => {
  let h: Harness;
  let t: Awaited<ReturnType<Harness['team']>>;
  let rx: Receiver;
  let boardId: string;
  let columnId: string;

  beforeAll(async () => {
    h = await Harness.create();
    t = await h.team();
    rx = new Receiver();
    await rx.start();
    const b = await h.board(t.owner, t.wsId);
    boardId = b.boardId;
    columnId = b.columns[0].id;
  });
  afterAll(async () => {
    await rx.close();
    await h.close();
  });
  beforeEach(() => {
    rx.received = [];
    rx.status = 200;
  });

  const create = async (events = ['card.created'], url = rx.url) =>
    (await h.as(t.admin).post(`/api/workspaces/${t.wsId}/webhooks`, { url, events }).expect(201)).body as { id: string; secret: string };

  it('lists the supported events', async () => {
    const r = await h.as(t.viewer).get('/api/webhook-events').expect(200);
    expect(r.body).toEqual(expect.arrayContaining(['card.created', 'card.moved', 'comment.created', 'member.joined', 'attachment.added']));
  });

  it('shows the secret once and stores it encrypted', async () => {
    const w = await create();
    expect(w.secret).toMatch(/^whsec_/);
    const list = await h.as(t.owner).get(`/api/workspaces/${t.wsId}/webhooks`).expect(200);
    expect(list.body.find((x: { id: string }) => x.id === w.id)).toBeDefined();
    expect(JSON.stringify(list.body)).not.toContain(w.secret);
    const row = await h.prisma.webhook.findUniqueOrThrow({ where: { id: w.id } });
    expect(row.secretEnc).not.toContain(w.secret.slice(6));
    const audit = await h.prisma.auditLog.findMany({ where: { entityId: w.id } });
    expect(JSON.stringify(audit)).not.toContain(w.secret);
    await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
  });

  it('only Owner/Admin manage webhooks; Member and Viewer get 403, outsiders 404', async () => {
    const w = await create();
    const d = await h.as(t.admin).post(`/api/webhooks/${w.id}/ping`).expect(200);
    for (const u of [t.member, t.viewer]) {
      const as = h.as(u);
      const responses = [
        await as.get(`/api/workspaces/${t.wsId}/webhooks`),
        await as.post(`/api/workspaces/${t.wsId}/webhooks`, { url: rx.url, events: ['card.created'] }),
        await as.patch(`/api/webhooks/${w.id}`, { active: false }),
        await as.post(`/api/webhooks/${w.id}/rotate-secret`),
        await as.post(`/api/webhooks/${w.id}/ping`),
        await as.get(`/api/webhooks/${w.id}/deliveries`),
        await as.post(`/api/webhook-deliveries/${d.body.id}/redeliver`),
        await as.del(`/api/webhooks/${w.id}`),
      ];
      for (const r of responses) expect([r.status, r.body.code]).toEqual([403, 'INSUFFICIENT_ROLE']);
    }
    const as = h.as(t.outsider);
    for (const r of [
      await as.get(`/api/workspaces/${t.wsId}/webhooks`),
      await as.post(`/api/workspaces/${t.wsId}/webhooks`, { url: rx.url, events: ['card.created'] }),
    ])
      expect(r.status).toBe(404);
    for (const r of [
      await as.patch(`/api/webhooks/${w.id}`, { active: false }),
      await as.post(`/api/webhooks/${w.id}/rotate-secret`),
      await as.post(`/api/webhooks/${w.id}/ping`),
      await as.get(`/api/webhooks/${w.id}/deliveries`),
      await as.del(`/api/webhooks/${w.id}`),
    ])
      expect([r.status, r.body.code]).toEqual([404, 'WEBHOOK_NOT_FOUND']);
    const rd = await as.post(`/api/webhook-deliveries/${d.body.id}/redeliver`);
    expect([rd.status, rd.body.code]).toEqual([404, 'DELIVERY_NOT_FOUND']);
    await h.http().get(`/api/workspaces/${t.wsId}/webhooks`).expect(401);

    // API tokens cannot manage webhooks at all, whatever the role.
    for (const u of [t.member, t.admin]) {
      const tok = (await h.as(u).post('/api/me/tokens', { name: 'w', scope: 'WRITE', expiresInDays: 1 }).expect(201)).body.token;
      const list = await h.as({ token: tok }).get(`/api/workspaces/${t.wsId}/webhooks`).expect(403);
      expect(list.body.code).toBe('API_TOKEN_NOT_ALLOWED');
      await h.as({ token: tok }).post(`/api/webhooks/${w.id}/ping`).expect(403);
    }

    // Ex-admins lose access immediately.
    await h.as(t.owner).patch(`/api/workspaces/${t.wsId}/members/${t.admin.id}`, { role: 'MEMBER' }).expect(200);
    await h.as(t.admin).get(`/api/webhooks/${w.id}/deliveries`).expect(403);
    await h.as(t.owner).patch(`/api/workspaces/${t.wsId}/members/${t.admin.id}`, { role: 'ADMIN' }).expect(200);
    await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
  });

  it('delivers subscribed events with a valid HMAC signature and records history', async () => {
    const w = await create(['card.created', 'comment.created']);
    const card = await h.as(t.member).post(`/api/boards/${boardId}/cards`, { columnId, title: 'Hook me' }).expect(201);
    const target = (await h.as(t.member).get(`/api/boards/${boardId}`)).body.columns[1].id;
    // card.moved is not subscribed.
    const other = await h.card(t.member, boardId, columnId, 'Other');
    rx.received = [];
    await h.as(t.member).post(`/api/cards/${other}/move`, { columnId: target, index: 0 }).expect(200);
    expect(rx.received).toHaveLength(0);

    await h.as(t.member).post(`/api/cards/${card.body.id}/comments`, { body: 'hello' }).expect(201);
    expect(rx.received).toHaveLength(1);
    const [r] = rx.received;
    expect(r.headers['x-taskflow-event']).toBe('comment.created');
    expect(r.headers['content-type']).toBe('application/json');
    expect(verify(w.secret, r)).toBe(true);
    expect(verify('whsec_wrong', r)).toBe(false);
    const payload = JSON.parse(r.body);
    expect(payload).toMatchObject({ event: 'comment.created', workspaceId: t.wsId, actorId: t.member.id, data: { cardId: card.body.id } });
    expect(payload.id).toBe(r.headers['x-taskflow-delivery']);

    const hist = await h.as(t.admin).get(`/api/webhooks/${w.id}/deliveries`).expect(200);
    expect(hist.body.items.map((d: { event: string; status: string }) => [d.event, d.status])).toEqual([
      ['comment.created', 'SUCCESS'],
      ['card.created', 'SUCCESS'],
      ['card.created', 'SUCCESS'],
    ]);
    expect(hist.body.items[0]).toMatchObject({ attempts: 1, responseStatus: 200 });

    // Inactive webhooks receive nothing.
    await h.as(t.admin).patch(`/api/webhooks/${w.id}`, { active: false }).expect(200);
    rx.received = [];
    await h.card(t.member, boardId, columnId, 'Silent');
    expect(rx.received).toHaveLength(0);
    await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
  });

  it('does not leak events across workspaces', async () => {
    const w = await create(['card.created']);
    const ws2 = await h.as(t.owner).post('/api/workspaces', { name: 'Elsewhere' }).expect(201);
    const b = await h.board(t.owner, ws2.body.id);
    await h.card(t.owner, b.boardId, b.columns[0].id);
    expect(rx.received).toHaveLength(0);
    await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
  });

  it('retries failures, marks the last attempt FAILED, and supports manual redelivery', async () => {
    const svc = h.app.get(WebhooksService);
    const w = await create(['card.created']);
    rx.status = 500;
    await h.card(t.member, boardId, columnId, 'Fails');
    const [d] = (await h.as(t.admin).get(`/api/webhooks/${w.id}/deliveries`).expect(200)).body.items;
    // Without Redis the test queue runs a single, final attempt.
    expect(d).toMatchObject({ status: 'FAILED', responseStatus: 500, attempts: 1, error: 'HTTP 500' });

    // A non-final attempt leaves the delivery pending and throws so the queue retries.
    const p = await h.as(t.admin).post(`/api/webhook-deliveries/${d.id}/redeliver`).expect(200);
    await h.prisma.webhookDelivery.update({ where: { id: p.body.id }, data: { status: 'PENDING', attempts: 0 } });
    await expect(svc.attempt(p.body.id, { attempt: 1, final: false })).rejects.toThrow('HTTP 500');
    expect(await h.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: p.body.id } })).toMatchObject({ status: 'PENDING', attempts: 1 });
    await svc.attempt(p.body.id, { attempt: 2, final: true });
    expect(await h.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: p.body.id } })).toMatchObject({ status: 'FAILED', attempts: 2 });

    // Redirects are not followed and count as failures.
    rx.status = 302;
    const r302 = await h.as(t.admin).post(`/api/webhook-deliveries/${d.id}/redeliver`).expect(200);
    expect(r302.body).toMatchObject({ status: 'FAILED', responseStatus: 302 });

    rx.status = 200;
    rx.received = [];
    const ok = await h.as(t.admin).post(`/api/webhook-deliveries/${d.id}/redeliver`).expect(200);
    expect(ok.body).toMatchObject({ status: 'SUCCESS', redeliveryOf: d.id, event: 'card.created' });
    expect(rx.received).toHaveLength(1);
    expect(JSON.parse(rx.received[0].body).id).toBe(d.id);
    expect(await h.auditActions(t.wsId)).toEqual(expect.arrayContaining(['webhook.redelivered']));
    await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
  });

  it('ping and rotate-secret: new secret signs new deliveries', async () => {
    const w = await create(['card.created']);
    const rot = await h.as(t.owner).post(`/api/webhooks/${w.id}/rotate-secret`).expect(200);
    expect(rot.body.secret).toMatch(/^whsec_/);
    expect(rot.body.secret).not.toBe(w.secret);
    const ping = await h.as(t.owner).post(`/api/webhooks/${w.id}/ping`).expect(200);
    expect(ping.body).toMatchObject({ event: 'ping', status: 'SUCCESS' });
    expect(verify(rot.body.secret, rx.received[0])).toBe(true);
    expect(verify(w.secret, rx.received[0])).toBe(false);
    expect(await h.auditActions(t.wsId)).toEqual(expect.arrayContaining(['webhook.created', 'webhook.secret_rotated', 'webhook.deleted']));
    await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
  });

  it('validates URL and events, and redacts query strings in the audit log', async () => {
    const bad = async (body: object, code: string) => {
      const r = await h.as(t.admin).post(`/api/workspaces/${t.wsId}/webhooks`, body);
      expect([r.status, r.body.code]).toEqual([400, code]);
    };
    await bad({ url: 'ftp://example.com/x', events: ['card.created'] }, 'WEBHOOK_URL_INVALID');
    await bad({ url: 'not a url', events: ['card.created'] }, 'WEBHOOK_URL_INVALID');
    await bad({ url: 'https://user:pw@example.com/x', events: ['card.created'] }, 'WEBHOOK_URL_INVALID');
    await bad({ url: 'https://example.com/x', events: [] }, 'WEBHOOK_EVENTS_INVALID');
    await bad({ url: 'https://example.com/x', events: ['user.deleted'] }, 'WEBHOOK_EVENTS_INVALID');

    const w = await create(['card.created'], 'https://example.com/hook?token=supersecret');
    const entry = await h.prisma.auditLog.findFirstOrThrow({ where: { entityId: w.id, action: 'webhook.created' } });
    expect(JSON.stringify(entry.metadata)).not.toContain('supersecret');
    await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
  });

  it('gives up on endpoints that trickle a response past the deadline', async () => {
    const sockets = new Set<import('node:net').Socket>();
    const slow = createServer((_req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write('.'), 50);
      res.on('close', () => clearInterval(timer));
    });
    slow.on('connection', (s) => sockets.add(s));
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
    try {
      const started = Date.now();
      const res = await postJson(`http://127.0.0.1:${(slow.address() as AddressInfo).port}/`, '{}', {}, { timeoutMs: 300, allowPrivate: true });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(res.durationMs).toBeLessThan(2000);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((r) => slow.close(r));
    }
  });

  describe('SSRF protection (private destinations not allowed)', () => {
    beforeAll(() => (process.env.WEBHOOK_ALLOW_PRIVATE = 'false'));
    afterAll(() => (process.env.WEBHOOK_ALLOW_PRIVATE = 'true'));

    it('rejects internal addresses when creating or updating', async () => {
      for (const url of [
        'http://127.0.0.1:8080/',
        'http://localhost/',
        'http://api.localhost/',
        'http://10.1.2.3/',
        'http://192.168.1.1/',
        'http://172.16.0.1/',
        'http://169.254.169.254/latest/meta-data',
        'http://[::1]/',
        'http://[fd00::1]/',
        'http://[::ffff:127.0.0.1]/',
        'http://0.0.0.0/',
        'http://100.64.0.1/',
      ]) {
        const r = await h.as(t.admin).post(`/api/workspaces/${t.wsId}/webhooks`, { url, events: ['card.created'] });
        expect([url, r.status, r.body.code]).toEqual([url, 400, 'WEBHOOK_URL_NOT_ALLOWED']);
      }
      const w = await create(['card.created'], 'https://example.com/hook');
      const r = await h.as(t.admin).patch(`/api/webhooks/${w.id}`, { url: 'http://127.0.0.1/' }).expect(400);
      expect(r.body.code).toBe('WEBHOOK_URL_NOT_ALLOWED');
      await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
    });

    it('refuses at connect time when a hostname resolves to an internal address', async () => {
      // Simulates DNS rebinding: the stored hostname now resolves to loopback.
      const port = new URL(rx.url).port;
      const res = await postJson(`http://localhost:${port}/hook`, '{}', {}, { timeoutMs: 2000, allowPrivate: false });
      expect(res.status).toBeNull();
      expect(res.error).toContain('not allowed');
      expect(rx.received).toHaveLength(0);

      const w = await create(['card.created'], 'https://example.com/hook');
      await h.prisma.webhook.update({ where: { id: w.id }, data: { url: `http://localhost:${port}/hook` } });
      const ping = await h.as(t.admin).post(`/api/webhooks/${w.id}/ping`).expect(200);
      expect(ping.body.status).toBe('FAILED');
      expect(ping.body.error).toContain('not allowed');
      expect(rx.received).toHaveLength(0);
      await h.as(t.admin).del(`/api/webhooks/${w.id}`).expect(204);
    });

    it('checks literal IP destinations again at send time', async () => {
      const res = await postJson(rx.url, '{}', {}, { timeoutMs: 2000, allowPrivate: false });
      expect(res.status).toBeNull();
      expect(res.error).toContain('not allowed');
      expect(rx.received).toHaveLength(0);
    });

    it('classifies addresses', () => {
      for (const a of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', 'fe80::1', '::ffff:10.0.0.1', '0.0.0.0', 'garbage']) expect([a, isBlockedAddress(a)]).toEqual([a, true]);
      for (const a of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) expect([a, isBlockedAddress(a)]).toEqual([a, false]);
      expect(validateWebhookUrl('http://127.0.0.1/', true)).toBeNull();
    });
  });
});
