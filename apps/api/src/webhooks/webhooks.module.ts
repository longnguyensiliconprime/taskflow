import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Ctx, NoApiToken, Trim, type ReqCtx } from '../common/context';
import { WEBHOOK_EVENTS, WebhooksService } from './webhooks.service';

export class CreateWebhookDto {
  @Trim()
  @IsString()
  @MaxLength(2000)
  url: string;

  @IsArray()
  @ArrayMaxSize(WEBHOOK_EVENTS.length)
  @IsString({ each: true })
  events: string[];

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateWebhookDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  url?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(WEBHOOK_EVENTS.length)
  @IsString({ each: true })
  events?: string[];

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class CursorQuery {
  @IsOptional()
  @IsUUID()
  cursor?: string;
}

@ApiTags('webhooks')
@ApiBearerAuth()
// A leaked token must not be able to set up a channel that keeps leaking events after it is revoked.
@NoApiToken()
@Controller()
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get('webhook-events')
  events() {
    return WEBHOOK_EVENTS;
  }

  @Get('workspaces/:wsId/webhooks')
  list(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string) {
    return this.webhooks.list(ctx.userId, wsId);
  }

  /** The signing secret is returned only here and from rotate-secret. */
  @Post('workspaces/:wsId/webhooks')
  create(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Body() dto: CreateWebhookDto) {
    return this.webhooks.create(ctx, wsId, dto);
  }

  @Patch('webhooks/:id')
  update(@Ctx() ctx: ReqCtx, @Param('id') id: string, @Body() dto: UpdateWebhookDto) {
    return this.webhooks.update(ctx, id, dto);
  }

  @HttpCode(204)
  @Delete('webhooks/:id')
  remove(@Ctx() ctx: ReqCtx, @Param('id') id: string) {
    return this.webhooks.remove(ctx, id);
  }

  @HttpCode(200)
  @Post('webhooks/:id/rotate-secret')
  rotate(@Ctx() ctx: ReqCtx, @Param('id') id: string) {
    return this.webhooks.rotateSecret(ctx, id);
  }

  @HttpCode(200)
  @Post('webhooks/:id/ping')
  ping(@Ctx() ctx: ReqCtx, @Param('id') id: string) {
    return this.webhooks.ping(ctx, id);
  }

  @Get('webhooks/:id/deliveries')
  deliveries(@Ctx() ctx: ReqCtx, @Param('id') id: string, @Query() q: CursorQuery) {
    return this.webhooks.deliveries(ctx.userId, id, q.cursor);
  }

  @HttpCode(200)
  @Post('webhook-deliveries/:id/redeliver')
  redeliver(@Ctx() ctx: ReqCtx, @Param('id') id: string) {
    return this.webhooks.redeliver(ctx, id);
  }
}

@Module({ providers: [WebhooksService], controllers: [WebhooksController], exports: [WebhooksService] })
export class WebhooksModule {}
