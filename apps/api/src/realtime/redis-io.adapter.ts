import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import IORedis from 'ioredis';
import type { ServerOptions } from 'socket.io';

/** Socket.IO adapter that relays room broadcasts through Redis pub/sub so several API instances share rooms. */
export class RedisIoAdapter extends IoAdapter {
  private adapterCtor: ReturnType<typeof createAdapter> | null = null;
  private clients: IORedis[] = [];

  constructor(app: INestApplicationContext) {
    super(app);
  }

  async connect(url: string) {
    const pub = new IORedis(url);
    const sub = pub.duplicate();
    this.clients = [pub, sub];
    this.adapterCtor = createAdapter(pub, sub);
  }

  createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, options);
    if (this.adapterCtor) server.adapter(this.adapterCtor);
    return server;
  }

  async close() {
    await Promise.allSettled(this.clients.map((c) => c.quit()));
  }
}
