import { Harness, type TestUser } from './helpers';

describe('Workspace roles & permissions', () => {
  let h: Harness;
  let t: Awaited<ReturnType<Harness['team']>>;
  let boardId: string;
  let todo: string;
  let cardId: string;

  beforeAll(async () => {
    h = await Harness.create();
    t = await h.team();
    const b = await h.board(t.owner, t.wsId);
    boardId = b.boardId;
    todo = b.columns[0].id;
    cardId = await h.card(t.owner, boardId, todo, 'Owner card');
  });
  afterAll(() => h.close());

  describe('outsider', () => {
    it('gets 404 (not 403) everywhere so ids do not leak', async () => {
      const as = h.as(t.outsider);
      for (const url of [`/api/workspaces/${t.wsId}`, `/api/workspaces/${t.wsId}/members`, `/api/workspaces/${t.wsId}/boards`, `/api/boards/${boardId}`, `/api/cards/${cardId}`, `/api/workspaces/${t.wsId}/audit`]) {
        await as.get(url).expect(404);
      }
      await as.post(`/api/boards/${boardId}/cards`, { columnId: todo, title: 'x' }).expect(404);
      await as.post(`/api/cards/${cardId}/comments`, { body: 'hi' }).expect(404);
    });
  });

  describe('viewer', () => {
    it('can read and comment', async () => {
      const as = h.as(t.viewer);
      await as.get(`/api/boards/${boardId}`).expect(200);
      await as.get(`/api/cards/${cardId}`).expect(200);
      await as.post(`/api/cards/${cardId}/comments`, { body: 'Looks good' }).expect(201);
    });

    it('cannot change anything else', async () => {
      const as = h.as(t.viewer);
      await as.post(`/api/workspaces/${t.wsId}/boards`, { name: 'Nope' }).expect(403);
      await as.post(`/api/boards/${boardId}/cards`, { columnId: todo, title: 'x' }).expect(403);
      await as.patch(`/api/cards/${cardId}`, { title: 'hacked' }).expect(403);
      await as.post(`/api/cards/${cardId}/move`, { columnId: todo, index: 0 }).expect(403);
      await as.post(`/api/cards/${cardId}/archive`).expect(403);
      await as.post(`/api/boards/${boardId}/columns`, { name: 'x' }).expect(403);
      await as.post(`/api/workspaces/${t.wsId}/invites`, { role: 'VIEWER' }).expect(403);
      await as.get(`/api/workspaces/${t.wsId}/audit`).expect(403);
    });
  });

  describe('member', () => {
    it('works on cards of shared boards and creates boards', async () => {
      const as = h.as(t.member);
      await as.patch(`/api/cards/${cardId}`, { priority: 'HIGH' }).expect(200);
      const own = await h.card(t.member, boardId, todo, 'Member card');
      await as.post(`/api/cards/${own}/move`, { columnId: todo, index: 0 }).expect(200);
      await as.post(`/api/workspaces/${t.wsId}/boards`, { name: 'Mine' }).expect(201);
    });

    it('may delete only cards they created; may archive any', async () => {
      const as = h.as(t.member);
      const own = await h.card(t.member, boardId, todo, 'Delete me');
      await as.del(`/api/cards/${own}`).expect(204);
      const other = await h.card(t.member2, boardId, todo, 'Not yours');
      const res = await as.del(`/api/cards/${other}`).expect(403);
      expect(res.body.code).toBe('INSUFFICIENT_ROLE');
      await as.post(`/api/cards/${other}/archive`).expect(200);
    });

    it('cannot manage the workspace, members, invites, audit or other people’s boards', async () => {
      const as = h.as(t.member);
      await as.patch(`/api/workspaces/${t.wsId}`, { name: 'x' }).expect(403);
      await as.patch(`/api/workspaces/${t.wsId}/members/${t.viewer.id}`, { role: 'MEMBER' }).expect(403);
      await as.del(`/api/workspaces/${t.wsId}/members/${t.viewer.id}`).expect(403);
      await as.post(`/api/workspaces/${t.wsId}/invites`, { role: 'VIEWER' }).expect(403);
      await as.get(`/api/workspaces/${t.wsId}/audit`).expect(403);
      await as.patch(`/api/boards/${boardId}`, { name: 'renamed' }).expect(403);
      await as.del(`/api/boards/${boardId}`).expect(403);
    });
  });

  describe('admin', () => {
    it('can invite members and viewers but not admins', async () => {
      const as = h.as(t.admin);
      await as.post(`/api/workspaces/${t.wsId}/invites`, { role: 'MEMBER' }).expect(201);
      await as.post(`/api/workspaces/${t.wsId}/invites`, { role: 'VIEWER' }).expect(201);
      await as.post(`/api/workspaces/${t.wsId}/invites`, { role: 'ADMIN' }).expect(403);
      await as.post(`/api/workspaces/${t.wsId}/invites`, { role: 'OWNER' }).expect(400);
    });

    it('can change roles below admin but not promote to admin, touch the owner, or itself', async () => {
      const as = h.as(t.admin);
      await as.patch(`/api/workspaces/${t.wsId}/members/${t.member2.id}`, { role: 'VIEWER' }).expect(200);
      await as.patch(`/api/workspaces/${t.wsId}/members/${t.member2.id}`, { role: 'MEMBER' }).expect(200);
      await as.patch(`/api/workspaces/${t.wsId}/members/${t.member2.id}`, { role: 'ADMIN' }).expect(403);
      await as.patch(`/api/workspaces/${t.wsId}/members/${t.owner.id}`, { role: 'MEMBER' }).expect(403);
      await as.del(`/api/workspaces/${t.wsId}/members/${t.owner.id}`).expect(403);
      const self = await as.patch(`/api/workspaces/${t.wsId}/members/${t.admin.id}`, { role: 'MEMBER' }).expect(403);
      expect(self.body.code).toBe('CANNOT_CHANGE_OWN_ROLE');
    });

    it('cannot remove or demote another admin', async () => {
      const second = await h.user('Admin2');
      await h.join(t.wsId, t.owner, second, 'ADMIN');
      await h.as(t.admin).patch(`/api/workspaces/${t.wsId}/members/${second.id}`, { role: 'MEMBER' }).expect(403);
      await h.as(t.admin).del(`/api/workspaces/${t.wsId}/members/${second.id}`).expect(403);
      await h.as(t.owner).del(`/api/workspaces/${t.wsId}/members/${second.id}`).expect(204);
    });

    it('manages any board and reads the audit log', async () => {
      const mine = await h.board(t.member, t.wsId);
      await h.as(t.admin).patch(`/api/boards/${mine.boardId}`, { name: 'Renamed by admin' }).expect(200);
      await h.as(t.admin).get(`/api/workspaces/${t.wsId}/audit`).expect(200);
    });

    it('can rename but not delete the workspace', async () => {
      await h.as(t.admin).patch(`/api/workspaces/${t.wsId}`, { name: 'Team' }).expect(200);
      await h.as(t.admin).del(`/api/workspaces/${t.wsId}`, { confirmName: 'Team' }).expect(403);
    });
  });

  describe('comments', () => {
    it('only the author edits; author or admin deletes', async () => {
      const c = await h.as(t.viewer).post(`/api/cards/${cardId}/comments`, { body: 'mine' }).expect(201);
      const id = c.body.id;
      const edit = await h.as(t.member).patch(`/api/comments/${id}`, { body: 'edited' }).expect(403);
      expect(edit.body.code).toBe('NOT_COMMENT_AUTHOR');
      await h.as(t.admin).patch(`/api/comments/${id}`, { body: 'edited' }).expect(403);
      await h.as(t.viewer).patch(`/api/comments/${id}`, { body: 'edited' }).expect(200);
      await h.as(t.member).del(`/api/comments/${id}`).expect(403);
      await h.as(t.admin).del(`/api/comments/${id}`).expect(204);
    });
  });

  describe('private boards', () => {
    it('are visible only to the creator and admins/owner', async () => {
      const priv = await h.board(t.member, t.wsId, { visibility: 'PRIVATE' });
      const listFor = async (u: TestUser) =>
        (await h.as(u).get(`/api/workspaces/${t.wsId}/boards`).expect(200)).body.map((b: { id: string }) => b.id);
      expect(await listFor(t.member)).toContain(priv.boardId);
      expect(await listFor(t.member2)).not.toContain(priv.boardId);
      expect(await listFor(t.viewer)).not.toContain(priv.boardId);
      expect(await listFor(t.admin)).toContain(priv.boardId);
      await h.as(t.member2).get(`/api/boards/${priv.boardId}`).expect(404);
      await h.as(t.viewer).get(`/api/boards/${priv.boardId}`).expect(404);
      await h.as(t.owner).get(`/api/boards/${priv.boardId}`).expect(200);
    });

    it('cannot have cards assigned to people who cannot see them', async () => {
      const priv = await h.board(t.member, t.wsId, { visibility: 'PRIVATE' });
      const res = await h.as(t.member).post(`/api/boards/${priv.boardId}/cards`, { columnId: priv.columns[0].id, title: 'x', assigneeId: t.member2.id }).expect(400);
      expect(res.body.code).toBe('INVALID_ASSIGNEE');
      await h.as(t.member).post(`/api/boards/${priv.boardId}/cards`, { columnId: priv.columns[0].id, title: 'x', assigneeId: t.admin.id }).expect(201);
    });

    it('viewers cannot be assignees', async () => {
      await h.as(t.member).patch(`/api/cards/${cardId}`, { assigneeId: t.viewer.id }).expect(400);
      await h.as(t.member).patch(`/api/cards/${cardId}`, { assigneeId: t.member2.id }).expect(200);
    });
  });

  describe('invites', () => {
    it('respects maxUses, revocation and existing membership', async () => {
      const inv = await h.as(t.admin).post(`/api/workspaces/${t.wsId}/invites`, { role: 'MEMBER', maxUses: 1 }).expect(201);
      expect(inv.body.token).toEqual(expect.any(String));
      const [a, b] = await Promise.all([h.user('InvA'), h.user('InvB')]);
      const preview = await h.as(a).get(`/api/invites/${inv.body.token}`).expect(200);
      expect(preview.body).toMatchObject({ role: 'MEMBER', status: 'active', alreadyMember: false, workspace: { id: t.wsId } });
      await h.as(a).post(`/api/invites/${inv.body.token}/accept`).expect(200);
      const used = await h.as(b).post(`/api/invites/${inv.body.token}/accept`).expect(409);
      expect(used.body.code).toBe('INVITE_USED_UP');

      const again = await h.as(t.viewer).post(`/api/invites/${inv.body.token}/accept`).expect(200);
      expect(again.body).toMatchObject({ alreadyMember: true, role: 'VIEWER' });

      const inv2 = await h.as(t.admin).post(`/api/workspaces/${t.wsId}/invites`, { role: 'VIEWER' }).expect(201);
      await h.as(t.admin).del(`/api/workspaces/${t.wsId}/invites/${inv2.body.invite.id}`).expect(204);
      const revoked = await h.as(b).post(`/api/invites/${inv2.body.token}/accept`).expect(409);
      expect(revoked.body.code).toBe('INVITE_REVOKED');
      await h.as(b).get('/api/invites/not-a-real-token').expect(404);
    });

    it('rejects expired invites', async () => {
      const inv = await h.as(t.owner).post(`/api/workspaces/${t.wsId}/invites`, { role: 'VIEWER' }).expect(201);
      await h.prisma.invite.update({ where: { id: inv.body.invite.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const u = await h.user('Late');
      const res = await h.as(u).post(`/api/invites/${inv.body.token}/accept`).expect(409);
      expect(res.body.code).toBe('INVITE_EXPIRED');
    });
  });

  describe('membership changes', () => {
    it('removed members lose access immediately and their card assignments are cleared', async () => {
      const temp = await h.user('Temp');
      await h.join(t.wsId, t.owner, temp, 'MEMBER');
      const c = await h.card(t.owner, boardId, todo, 'Assigned');
      await h.as(t.owner).patch(`/api/cards/${c}`, { assigneeId: temp.id }).expect(200);
      await h.as(t.admin).del(`/api/workspaces/${t.wsId}/members/${temp.id}`).expect(204);
      await h.as(temp).get(`/api/boards/${boardId}`).expect(404);
      const card = await h.prisma.card.findUniqueOrThrow({ where: { id: c } });
      expect(card.assigneeId).toBeNull();
    });

    it('members can leave; the owner cannot', async () => {
      const temp = await h.user('Leaver');
      await h.join(t.wsId, t.owner, temp, 'VIEWER');
      await h.as(temp).post(`/api/workspaces/${t.wsId}/leave`).expect(204);
      await h.as(temp).get(`/api/workspaces/${t.wsId}`).expect(404);
      const res = await h.as(t.owner).post(`/api/workspaces/${t.wsId}/leave`).expect(409);
      expect(res.body.code).toBe('OWNER_CANNOT_LEAVE');
    });
  });
});

describe('Single owner invariant', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await Harness.create();
  });
  afterAll(() => h.close());

  it('ownership transfer keeps exactly one owner and demotes the old owner to admin', async () => {
    const t = await h.team();
    await h.as(t.admin).post(`/api/workspaces/${t.wsId}/transfer-ownership`, { userId: t.member.id }).expect(403);
    await h.as(t.owner).post(`/api/workspaces/${t.wsId}/transfer-ownership`, { userId: t.outsider.id }).expect(404);
    await h.as(t.owner).post(`/api/workspaces/${t.wsId}/transfer-ownership`, { userId: t.member.id }).expect(200);

    const owners = await h.prisma.membership.findMany({ where: { workspaceId: t.wsId, role: 'OWNER' } });
    expect(owners.map((o) => o.userId)).toEqual([t.member.id]);
    const old = await h.prisma.membership.findFirstOrThrow({ where: { workspaceId: t.wsId, userId: t.owner.id } });
    expect(old.role).toBe('ADMIN');

    await h.as(t.owner).post(`/api/workspaces/${t.wsId}/leave`).expect(204);
    await h.as(t.member).post(`/api/workspaces/${t.wsId}/leave`).expect(409);
  });

  it('nobody can assign OWNER through a role change', async () => {
    const t = await h.team();
    await h.as(t.owner).patch(`/api/workspaces/${t.wsId}/members/${t.admin.id}`, { role: 'OWNER' }).expect(400);
    await h.as(t.owner).patch(`/api/workspaces/${t.wsId}/members/${t.owner.id}`, { role: 'ADMIN' }).expect(403);
  });

  it('the database refuses a second owner even if application checks are bypassed', async () => {
    const t = await h.team();
    await expect(
      h.prisma.membership.update({ where: { workspaceId_userId: { workspaceId: t.wsId, userId: t.admin.id } }, data: { role: 'OWNER' } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('only the owner deletes the workspace, and must confirm its name', async () => {
    const t = await h.team();
    await h.as(t.admin).del(`/api/workspaces/${t.wsId}`, { confirmName: 'Team' }).expect(403);
    const res = await h.as(t.owner).del(`/api/workspaces/${t.wsId}`, { confirmName: 'team' }).expect(400);
    expect(res.body.code).toBe('CONFIRM_NAME_MISMATCH');
    await h.as(t.owner).del(`/api/workspaces/${t.wsId}`, { confirmName: 'Team' }).expect(204);
    await h.as(t.member).get(`/api/workspaces/${t.wsId}`).expect(404);
  });
});
