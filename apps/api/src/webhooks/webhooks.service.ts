import { Injectable, OnModuleInit } from '@nestjs/common';
import type { Prisma, Webhook } from '@prisma/client';
import { AccessService } from '../access/access.service';
import { AuditService, diffFields } from '../audit/audit.service';
import { config } from '../common/config';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { EventsService, type DomainEvent } from '../events/events.module';
import { JobsService, type JobInfo } from '../jobs/jobs.module';
import { PrismaService } from '../prisma/prisma.service';
import { decrypt, encrypt, newWebhookSecret, sign } from './crypto';
import { postJson, validateWebhookUrl } from './net';

export const WEBHOOK_EVENTS = [
  'card.created',
  'card.updated',
  'card.moved',
  'card.archived',
  'card.restored',
  'card.deleted',
  'comment.created',
  'comment.updated',
  'comment.deleted',
  'member.joined',
  'member.role_changed',
  'member.removed',
  'member.left',
  'attachment.added',
  'attachment.deleted',
] as const;
export const MAX_ATTEMPTS = 5;
const TIMEOUT_MS = 5_000;

export interface WebhookInput {
  url?: string;
  events?: string[];
  active?: boolean;
}

const publicView = (w: Webhook) => ({
  id: w.id,
  workspaceId: w.workspaceId,
  url: w.url,
  events: w.events,
  active: w.active,
  createdAt: w.createdAt,
  updatedAt: w.updatedAt,
});

/** Query strings can carry credentials, so the audit log records only origin and path. */
const redactUrl = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
};

@Injectable()
export class WebhooksService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit() {
    this.jobs.register<{ deliveryId: string }>('webhook', (d, info) => this.attempt(d.deliveryId, info), {
      attempts: MAX_ATTEMPTS,
      backoffMs: 10_000,
      concurrency: 10,
    });
    this.events.subscribe((e) => this.dispatch(e));
  }

  private checkUrl(url: string) {
    const err = validateWebhookUrl(url, config.webhookAllowPrivate());
    if (err) throw Errors.badRequest(err);
  }

  private checkEvents(events: string[]) {
    const bad = events.filter((e) => !(WEBHOOK_EVENTS as readonly string[]).includes(e));
    if (bad.length || !events.length) throw Errors.badRequest('WEBHOOK_EVENTS_INVALID', undefined, { invalid: bad });
  }

  /** Loads a webhook and requires Admin+ in its workspace; outsiders get 404. */
  private async load(userId: string, id: string) {
    const w = await this.prisma.webhook.findUnique({ where: { id } });
    if (!w) throw Errors.notFound('WEBHOOK_NOT_FOUND');
    try {
      await this.access.membership(userId, w.workspaceId);
    } catch {
      throw Errors.notFound('WEBHOOK_NOT_FOUND');
    }
    await this.access.requireRole(userId, w.workspaceId, 'ADMIN');
    return w;
  }

  async list(userId: string, wsId: string) {
    await this.access.requireRole(userId, wsId, 'ADMIN');
    const rows = await this.prisma.webhook.findMany({
      where: { workspaceId: wsId },
      orderBy: { createdAt: 'asc' },
      include: { deliveries: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true, createdAt: true, responseStatus: true } } },
    });
    return rows.map((w) => ({ ...publicView(w), lastDelivery: w.deliveries[0] ?? null }));
  }

  async create(ctx: ReqCtx, wsId: string, dto: Required<Pick<WebhookInput, 'url' | 'events'>> & WebhookInput) {
    await this.access.requireRole(ctx.userId, wsId, 'ADMIN');
    this.checkUrl(dto.url);
    this.checkEvents(dto.events);
    const secret = newWebhookSecret();
    const w = await this.prisma.$transaction(async (tx) => {
      const w = await tx.webhook.create({
        data: { workspaceId: wsId, url: dto.url, events: [...new Set(dto.events)], active: dto.active ?? true, secretEnc: encrypt(secret), createdById: ctx.userId },
      });
      await this.audit.log(
        { workspaceId: wsId, action: 'webhook.created', entityType: 'webhook', entityId: w.id, metadata: { url: redactUrl(w.url), events: w.events, active: w.active } },
        ctx,
        tx,
      );
      return w;
    });
    return { ...publicView(w), secret };
  }

  async update(ctx: ReqCtx, id: string, dto: WebhookInput) {
    const w = await this.load(ctx.userId, id);
    if (dto.url !== undefined) this.checkUrl(dto.url);
    if (dto.events !== undefined) this.checkEvents(dto.events);
    const patch = { url: dto.url, events: dto.events ? [...new Set(dto.events)] : undefined, active: dto.active };
    const changes = diffFields(w, patch);
    if (changes.url) changes.url = { from: redactUrl(w.url), to: redactUrl(dto.url!) };
    if (!Object.keys(changes).length) return publicView(w);
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.webhook.update({ where: { id }, data: patch });
      await this.audit.log({ workspaceId: w.workspaceId, action: 'webhook.updated', entityType: 'webhook', entityId: id, metadata: { changes } }, ctx, tx);
      return u;
    });
    return publicView(updated);
  }

  async remove(ctx: ReqCtx, id: string) {
    const w = await this.load(ctx.userId, id);
    await this.prisma.$transaction(async (tx) => {
      await this.audit.log({ workspaceId: w.workspaceId, action: 'webhook.deleted', entityType: 'webhook', entityId: id, metadata: { url: redactUrl(w.url) } }, ctx, tx);
      await tx.webhook.delete({ where: { id } });
    });
  }

  async rotateSecret(ctx: ReqCtx, id: string) {
    const w = await this.load(ctx.userId, id);
    const secret = newWebhookSecret();
    await this.prisma.$transaction(async (tx) => {
      await tx.webhook.update({ where: { id }, data: { secretEnc: encrypt(secret) } });
      await this.audit.log({ workspaceId: w.workspaceId, action: 'webhook.secret_rotated', entityType: 'webhook', entityId: id }, ctx, tx);
    });
    return { secret };
  }

  async deliveries(userId: string, id: string, cursor?: string) {
    await this.load(userId, id);
    const take = 30;
    const rows = await this.prisma.webhookDelivery.findMany({
      where: { webhookId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > take;
    const items = hasMore ? rows.slice(0, take) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
  }

  private async loadDelivery(userId: string, deliveryId: string) {
    const d = await this.prisma.webhookDelivery.findUnique({ where: { id: deliveryId } });
    if (!d) throw Errors.notFound('DELIVERY_NOT_FOUND');
    try {
      const w = await this.load(userId, d.webhookId);
      return { d, w };
    } catch (e) {
      if ((e as { status?: number }).status === 404) throw Errors.notFound('DELIVERY_NOT_FOUND');
      throw e;
    }
  }

  async redeliver(ctx: ReqCtx, deliveryId: string) {
    const { d, w } = await this.loadDelivery(ctx.userId, deliveryId);
    const copy = await this.prisma.$transaction(async (tx) => {
      const copy = await tx.webhookDelivery.create({
        data: { webhookId: w.id, event: d.event, payload: d.payload as Prisma.InputJsonValue, redeliveryOf: d.id },
      });
      await this.audit.log(
        { workspaceId: w.workspaceId, action: 'webhook.redelivered', entityType: 'webhook', entityId: w.id, metadata: { deliveryId: d.id, newDeliveryId: copy.id, event: d.event } },
        ctx,
        tx,
      );
      return copy;
    });
    await this.jobs.add('webhook', { deliveryId: copy.id });
    return this.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: copy.id } });
  }

  async ping(ctx: ReqCtx, id: string) {
    const w = await this.load(ctx.userId, id);
    const d = await this.createDelivery(w, 'ping', { webhookId: w.id, message: 'pong' }, ctx.userId);
    await this.jobs.add('webhook', { deliveryId: d.id });
    return this.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
  }

  private createDelivery(w: Webhook, event: string, data: Record<string, unknown>, actorId: string | null) {
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.webhookDelivery.create({ data: { webhookId: w.id, event, payload: {} } });
      const payload = { id: d.id, event, createdAt: d.createdAt.toISOString(), workspaceId: w.workspaceId, actorId, data };
      return tx.webhookDelivery.update({ where: { id: d.id }, data: { payload: payload as Prisma.InputJsonValue } });
    });
  }

  async dispatch(e: DomainEvent) {
    if (!e.workspaceId || !(WEBHOOK_EVENTS as readonly string[]).includes(e.type)) return;
    const hooks = await this.prisma.webhook.findMany({ where: { workspaceId: e.workspaceId, active: true, events: { has: e.type } } });
    for (const w of hooks) {
      const d = await this.createDelivery(w, e.type, e.data, e.actorId);
      await this.jobs.add('webhook', { deliveryId: d.id });
    }
  }

  /** One delivery attempt. Throws on failure so the queue retries until the last attempt. */
  async attempt(deliveryId: string, info: JobInfo) {
    const d = await this.prisma.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { webhook: true } });
    if (!d || d.status === 'SUCCESS') return;
    if (!d.webhook.active) {
      await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'FAILED', error: 'webhook disabled' } });
      return;
    }
    const body = JSON.stringify(d.payload);
    const ts = Math.floor(Date.now() / 1000);
    const r = await postJson(
      d.webhook.url,
      body,
      {
        'Content-Type': 'application/json',
        'User-Agent': 'TaskFlow-Webhook/1.0',
        'X-TaskFlow-Event': d.event,
        'X-TaskFlow-Delivery': d.id,
        'X-TaskFlow-Signature': `t=${ts},v1=${sign(decrypt(d.webhook.secretEnc), ts, body)}`,
      },
      { timeoutMs: TIMEOUT_MS, allowPrivate: config.webhookAllowPrivate() },
    );
    const ok = r.status !== null && r.status >= 200 && r.status < 300;
    await this.prisma.webhookDelivery.update({
      where: { id: d.id },
      data: {
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
        responseStatus: r.status,
        error: ok ? null : (r.error ?? `HTTP ${r.status}`),
        durationMs: r.durationMs,
        status: ok ? 'SUCCESS' : info.final ? 'FAILED' : 'PENDING',
      },
    });
    if (!ok && !info.final) throw new Error(r.error ?? `HTTP ${r.status}`);
  }
}
