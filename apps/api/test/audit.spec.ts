import { Harness } from './helpers';

describe('Audit log', () => {
  let h: Harness;
  let t: Awaited<ReturnType<Harness['team']>>;

  beforeAll(async () => {
    h = await Harness.create();
    t = await h.team();
  });
  afterAll(() => h.close());

  it('records each data change with actor, client info and details', async () => {
    const { boardId, columns } = await h.board(t.member, t.wsId, { columns: ['A', 'B'] });
    const c = await h.card(t.member, boardId, columns[0].id, 'Write spec');
    await h.as(t.member).patch(`/api/cards/${c}`, { title: 'Write the spec', description: 'secret details', priority: 'URGENT' }).expect(200);
    await h.as(t.member).post(`/api/cards/${c}/move`, { columnId: columns[1].id, index: 0 }).expect(200);
    await h.as(t.viewer).post(`/api/cards/${c}/comments`, { body: 'nice' }).expect(201);

    const res = await h.as(t.admin).get(`/api/workspaces/${t.wsId}/audit?category=card`).expect(200);
    const [moved, updated, created] = res.body.items;
    expect([moved.action, updated.action, created.action]).toEqual(['card.moved', 'card.updated', 'card.created']);
    expect(moved).toMatchObject({ entityId: c, actor: { id: t.member.id, name: 'Member' }, metadata: { fromColumn: 'A', toColumn: 'B' } });
    expect(moved.ip).toBeTruthy();
    expect(updated.metadata.changes).toEqual({
      title: { from: 'Write spec', to: 'Write the spec' },
      priority: { from: 'MEDIUM', to: 'URGENT' },
      description: { changed: true },
    });
    expect(JSON.stringify(updated)).not.toContain('secret details');
  });

  it('covers membership, invite and ownership events', async () => {
    const actions = await h.auditActions(t.wsId);
    expect(actions.slice(0, 1)).toEqual(['workspace.created']);
    expect(actions.filter((a) => a === 'invite.created')).toHaveLength(4);
    expect(actions.filter((a) => a === 'invite.accepted')).toHaveLength(4);
    await h.as(t.owner).patch(`/api/workspaces/${t.wsId}/members/${t.member2.id}`, { role: 'VIEWER' }).expect(200);
    const last = await h.prisma.auditLog.findFirstOrThrow({ where: { workspaceId: t.wsId }, orderBy: { createdAt: 'desc' } });
    expect(last).toMatchObject({ action: 'member.role_changed', actorId: t.owner.id, entityId: t.member2.id, metadata: { from: 'MEMBER', to: 'VIEWER' } });
  });

  it('writes nothing for rejected or failed operations', async () => {
    const before = await h.prisma.auditLog.count({ where: { workspaceId: t.wsId } });
    await h.as(t.viewer).post(`/api/workspaces/${t.wsId}/boards`, { name: 'x' }).expect(403);
    await h.as(t.member).patch(`/api/workspaces/${t.wsId}/members/${t.viewer.id}`, { role: 'ADMIN' }).expect(403);
    const { boardId, columns } = await h.board(t.member, t.wsId, { columns: ['Busy'] });
    await h.card(t.member, boardId, columns[0].id);
    await h.as(t.member).del(`/api/columns/${columns[0].id}`).expect(409);
    const actions = (await h.prisma.auditLog.findMany({ where: { workspaceId: t.wsId }, orderBy: { createdAt: 'asc' }, skip: before })).map((a) => a.action);
    expect(actions).toEqual(['board.created', 'card.created']);
  });

  it('filters by actor and paginates without gaps or overlaps', async () => {
    const all = await h.prisma.auditLog.count({ where: { workspaceId: t.wsId } });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/api/workspaces/${t.wsId}/audit?limit=3${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await h.as(t.owner).get(url).expect(200);
      expect(res.body.items.length).toBeLessThanOrEqual(3);
      seen.push(...res.body.items.map((i: { id: string }) => i.id));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(all);
    expect(new Set(seen).size).toBe(all);

    const byViewer = await h.as(t.owner).get(`/api/workspaces/${t.wsId}/audit?actorId=${t.viewer.id}`).expect(200);
    expect(byViewer.body.items.length).toBeGreaterThan(0);
    expect(byViewer.body.items.every((i: { actorId: string }) => i.actorId === t.viewer.id)).toBe(true);

    const future = await h.as(t.owner).get(`/api/workspaces/${t.wsId}/audit?from=2999-01-01T00:00:00Z`).expect(200);
    expect(future.body.items).toEqual([]);
    await h.as(t.owner).get(`/api/workspaces/${t.wsId}/audit?category=nope`).expect(400);
  });

  it('is scoped to the workspace: an admin elsewhere cannot read it', async () => {
    const other = await h.as(t.outsider).post('/api/workspaces', { name: 'Other' }).expect(201);
    await h.as(t.outsider).get(`/api/workspaces/${t.wsId}/audit`).expect(404);
    const own = await h.as(t.outsider).get(`/api/workspaces/${other.body.id}/audit`).expect(200);
    expect(own.body.items.map((i: { action: string }) => i.action)).toEqual(['workspace.created']);
  });

  it('keeps the deletion record after a workspace is deleted', async () => {
    const ws = await h.as(t.outsider).post('/api/workspaces', { name: 'Doomed' }).expect(201);
    await h.as(t.outsider).del(`/api/workspaces/${ws.body.id}`, { confirmName: 'Doomed' }).expect(204);
    const rows = await h.prisma.auditLog.findMany({ where: { workspaceId: ws.body.id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.action)).toEqual(['workspace.created', 'workspace.deleted']);
    expect(rows[1].metadata).toMatchObject({ name: 'Doomed' });
  });
});
