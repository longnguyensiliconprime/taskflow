import { Global, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../common/config';

export interface JobInfo {
  attempt: number;
  /** True when no further retry will follow if this attempt throws. */
  final: boolean;
}
type Handler<T> = (data: T, info: JobInfo) => Promise<void>;

interface Registration {
  handler: Handler<any>;
  attempts: number;
  backoffMs: number;
}

/**
 * Background jobs on BullMQ when Redis is configured. Without Redis (unit tests)
 * a job runs once, inline, so callers observe its effects deterministically.
 */
@Injectable()
export class JobsService implements OnApplicationShutdown {
  private readonly logger = new Logger('Jobs');
  private readonly regs = new Map<string, Registration>();
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  private connection: IORedis | null = null;

  private conn() {
    this.connection ??= new IORedis(config.redisUrl(), { maxRetriesPerRequest: null });
    return this.connection;
  }

  register<T>(queue: string, handler: Handler<T>, opts: { attempts: number; backoffMs: number; concurrency?: number }) {
    this.regs.set(queue, { handler, attempts: opts.attempts, backoffMs: opts.backoffMs });
    if (!config.redisUrl()) return;
    const worker = new Worker(
      queue,
      async (job) => handler(job.data as T, { attempt: job.attemptsMade + 1, final: job.attemptsMade + 1 >= opts.attempts }),
      { connection: this.conn(), concurrency: opts.concurrency ?? 5 },
    );
    worker.on('failed', (job, err) => this.logger.warn(`${queue} job ${job?.id} attempt ${job?.attemptsMade} failed: ${err.message}`));
    worker.on('error', (err) => this.logger.warn(`${queue} worker: ${err.message}`));
    this.workers.push(worker);
  }

  async add<T>(queue: string, data: T) {
    const reg = this.regs.get(queue);
    if (!reg) throw new Error(`No handler registered for queue ${queue}`);
    if (!config.redisUrl()) {
      try {
        await reg.handler(data, { attempt: 1, final: true });
      } catch (e) {
        this.logger.warn(`${queue} inline job failed: ${(e as Error).message}`);
      }
      return;
    }
    let q = this.queues.get(queue);
    if (!q) {
      q = new Queue(queue, { connection: this.conn() });
      this.queues.set(queue, q);
    }
    await q.add(queue, data, {
      attempts: reg.attempts,
      backoff: { type: 'exponential', delay: reg.backoffMs },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }

  async onApplicationShutdown() {
    await Promise.allSettled([...this.workers.map((w) => w.close()), ...[...this.queues.values()].map((q) => q.close())]);
    await this.connection?.quit().catch(() => undefined);
  }
}

@Global()
@Module({ providers: [JobsService], exports: [JobsService] })
export class JobsModule {}
