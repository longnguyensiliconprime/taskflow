import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AccessService } from '../access/access.service';
import { validateSession } from '../auth/jwt.strategy';
import { API_TOKEN_PREFIX } from '../tokens/tokens.service';
import { EventsService, type DomainEvent } from '../events/events.module';
import { PrismaService } from '../prisma/prisma.service';

interface SocketData {
  userId: string;
  sessionId: string;
  name: string;
}
type AppSocket = Socket<any, any, any, SocketData>;

const boardRoom = (id: string) => `board:${id}`;
const userRoom = (id: string) => `user:${id}`;
const origins = () => process.env.WEB_ORIGIN?.split(',').map((o) => o.trim()).filter(Boolean) ?? [];

/**
 * Board rooms carry change notifications. Sockets authenticate with the same
 * short-lived access token as REST and are disconnected when it expires, so a
 * revoked session cannot keep listening; joining a room re-checks board access.
 */
@WebSocketGateway({ path: '/api/socket.io', cors: { origin: origins(), credentials: true } })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly logger = new Logger('Realtime');
  @WebSocketServer() server: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly events: EventsService,
  ) {}

  afterInit(server: Server) {
    server.use((socket, next) => {
      this.authenticate(socket as AppSocket).then(
        () => next(),
        () => next(new Error('UNAUTHENTICATED')),
      );
    });
    this.events.subscribe((e) => this.onEvent(e));
  }

  private async authenticate(socket: AppSocket) {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || token.startsWith(API_TOKEN_PREFIX)) throw new Error('no token');
    const payload = this.jwt.verify<{ sub: string; sid: string; exp: number }>(token);
    const auth = await validateSession(this.prisma, payload);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { name: true } });
    socket.data = { userId: auth.userId, sessionId: payload.sid, name: user.name };
    const timer = setTimeout(() => {
      socket.emit('auth:expired');
      socket.disconnect(true);
    }, Math.max(0, payload.exp * 1000 - Date.now()));
    socket.once('disconnect', () => clearTimeout(timer));
  }

  handleConnection(socket: AppSocket) {
    void socket.join(userRoom(socket.data.userId));
    socket.on('disconnecting', () => {
      const boards = [...socket.rooms].filter((r) => r.startsWith('board:')).map((r) => r.slice(6));
      setImmediate(() => boards.forEach((b) => void this.broadcastPresence(b)));
    });
  }

  @SubscribeMessage('board:join')
  async join(@ConnectedSocket() socket: AppSocket, @MessageBody() body: { boardId?: unknown }) {
    const boardId = typeof body?.boardId === 'string' ? body.boardId : '';
    try {
      await this.access.board(socket.data.userId, boardId, 'view');
    } catch {
      return { ok: false, code: 'BOARD_NOT_FOUND' };
    }
    await socket.join(boardRoom(boardId));
    await this.broadcastPresence(boardId);
    return { ok: true };
  }

  @SubscribeMessage('board:leave')
  async leave(@ConnectedSocket() socket: AppSocket, @MessageBody() body: { boardId?: unknown }) {
    const boardId = typeof body?.boardId === 'string' ? body.boardId : '';
    await socket.leave(boardRoom(boardId));
    await this.broadcastPresence(boardId);
    return { ok: true };
  }

  private async broadcastPresence(boardId: string) {
    const sockets = await this.server.in(boardRoom(boardId)).fetchSockets();
    const users = new Map<string, { id: string; name: string }>();
    for (const s of sockets) {
      const d = s.data as SocketData;
      if (d?.userId) users.set(d.userId, { id: d.userId, name: d.name });
    }
    this.server.to(boardRoom(boardId)).emit('board:presence', { boardId, users: [...users.values()] });
  }

  /** Drops sockets from board rooms they can no longer see. */
  private async recheck(room: string) {
    const sockets = await this.server.in(room).fetchSockets();
    const touched = new Set<string>();
    for (const s of sockets) {
      const d = s.data as SocketData;
      for (const r of s.rooms) {
        if (!r.startsWith('board:') || (room.startsWith('board:') && r !== room)) continue;
        const boardId = r.slice(6);
        const ok = await this.access.board(d.userId, boardId, 'view').then(
          () => true,
          () => false,
        );
        if (!ok) {
          s.leave(r);
          s.emit('board:access_lost', { boardId });
          touched.add(boardId);
        }
      }
    }
    for (const b of touched) await this.broadcastPresence(b);
  }

  private async closeBoard(boardId: string, e: DomainEvent) {
    this.server.to(boardRoom(boardId)).emit('board:event', { type: 'board.deleted', boardId, actorId: e.actorId, data: {} });
    this.server.in(boardRoom(boardId)).socketsLeave(boardRoom(boardId));
  }

  private async onEvent(e: DomainEvent) {
    if (!this.server) return;
    if (e.type === 'session.revoked') {
      const { userId, sessionIds, exceptSessionId } = e.data as { userId: string; sessionIds?: string[]; exceptSessionId?: string };
      for (const s of await this.server.in(userRoom(userId)).fetchSockets()) {
        const sid = (s.data as SocketData).sessionId;
        if ((sessionIds && !sessionIds.includes(sid)) || sid === exceptSessionId) continue;
        s.emit('auth:expired');
        s.disconnect(true);
      }
      return;
    }
    if (e.type === 'workspace.deleted') {
      for (const id of (e.data.boardIds as string[]) ?? []) await this.closeBoard(id, e);
      return;
    }
    if (e.type.startsWith('member.') && e.type !== 'member.joined') {
      const memberId = (e.data.member as { id?: string } | undefined)?.id;
      if (memberId) await this.recheck(userRoom(memberId));
      return;
    }
    if (!e.boardId) return;
    if (e.type === 'board.deleted') return this.closeBoard(e.boardId, e);
    const actor = e.actorId ? await this.prisma.user.findUnique({ where: { id: e.actorId }, select: { id: true, name: true } }) : null;
    this.server.to(boardRoom(e.boardId)).emit('board:event', { type: e.type, boardId: e.boardId, actor, data: e.data, at: new Date().toISOString() });
    if (e.type === 'board.updated' && (e.data.fields as string[] | undefined)?.includes('visibility')) await this.recheck(boardRoom(e.boardId));
  }
}
