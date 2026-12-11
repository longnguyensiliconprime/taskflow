import { Global, Injectable, Logger, Module } from '@nestjs/common';

export interface DomainEvent {
  type: string;
  /** Absent for account-level events such as session revocation. */
  workspaceId?: string;
  boardId?: string;
  actorId: string | null;
  data: Record<string, unknown>;
}
type Listener = (e: DomainEvent) => void | Promise<void>;

/**
 * Fan-out of committed changes to realtime clients and webhooks.
 * Publish only after the transaction that made the change has committed.
 */
@Injectable()
export class EventsService {
  private readonly logger = new Logger('Events');
  private readonly listeners: Listener[] = [];

  subscribe(l: Listener) {
    this.listeners.push(l);
  }

  async publish(e: DomainEvent) {
    await Promise.all(
      this.listeners.map(async (l) => {
        try {
          await l(e);
        } catch (err) {
          this.logger.warn(`listener failed for ${e.type}: ${(err as Error).message}`);
        }
      }),
    );
  }
}

@Global()
@Module({ providers: [EventsService], exports: [EventsService] })
export class EventsModule {}
