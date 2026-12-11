import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import type Redis from 'ioredis';
import { AccessModule } from './access/access.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { BoardsModule } from './boards/boards.module';
import { HealthController } from './health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { REDIS, RedisModule } from './redis/redis.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { AttachmentsModule } from './attachments/attachments.module';
import { EventsModule } from './events/events.module';
import { JobsModule } from './jobs/jobs.module';
import { MailModule } from './mail/mail.module';
import { RealtimeModule } from './realtime/realtime.module';
import { TokensModule } from './tokens/tokens.controller';
import { TokensServiceModule } from './tokens/tokens.service';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    RedisModule,
    ThrottlerModule.forRootAsync({
      imports: [RedisModule],
      inject: [REDIS],
      useFactory: (redis: Redis | null) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }],
        storage: redis ? new ThrottlerStorageRedisService(redis) : undefined,
        skipIf: () => process.env.THROTTLE_DISABLED === 'true',
      }),
    }),
    PrismaModule,
    AuditModule,
    AccessModule,
    JobsModule,
    EventsModule,
    MailModule,
    TokensServiceModule,
    AuthModule,
    WorkspacesModule,
    BoardsModule,
    AttachmentsModule,
    RealtimeModule,
    WebhooksModule,
    TokensModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}
