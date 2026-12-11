import { Harness } from './helpers';

describe('Boards, columns & card ordering', () => {
  let h: Harness;
  let t: Awaited<ReturnType<Harness['team']>>;

  beforeAll(async () => {
    h = await Harness.create();
    t = await h.team();
  });
  afterAll(() => h.close());

  const titles = async (boardId: string) => {
    const res = await h.as(t.owner).get(`/api/boards/${boardId}`).expect(200);
    return res.body.columns.map((c: { name: string; cards: { title: string; position: number }[] }) => ({
      name: c.name,
      cards: c.cards.map((x) => x.title),
      positions: c.cards.map((x) => x.position),
    }));
  };

  it('moves cards within and across columns keeping positions contiguous', async () => {
    const { boardId, columns } = await h.board(t.owner, t.wsId, { columns: ['A', 'B'] });
    const [a, b] = columns.map((c) => c.id);
    const ids: Record<string, string> = {};
    for (const n of ['1', '2', '3']) ids[n] = await h.card(t.member, boardId, a, n);

    await h.as(t.member).post(`/api/cards/${ids['3']}/move`, { columnId: a, index: 0 }).expect(200);
    await h.as(t.member).post(`/api/cards/${ids['1']}/move`, { columnId: b, index: 5 }).expect(200);
    expect(await titles(boardId)).toEqual([
      { name: 'A', cards: ['3', '2'], positions: [0, 1] },
      { name: 'B', cards: ['1'], positions: [0] },
    ]);
  });

  it('archives and restores cards, appending restored ones to the end', async () => {
    const { boardId, columns } = await h.board(t.owner, t.wsId, { columns: ['A'] });
    const a = columns[0].id;
    const x = await h.card(t.member, boardId, a, 'x');
    await h.card(t.member, boardId, a, 'y');
    await h.as(t.member).post(`/api/cards/${x}/archive`).expect(200);
    expect((await titles(boardId))[0]).toEqual({ name: 'A', cards: ['y'], positions: [0] });
    const archived = await h.as(t.viewer).get(`/api/boards/${boardId}/archived-cards`).expect(200);
    expect(archived.body.map((c: { id: string }) => c.id)).toEqual([x]);
    await h.as(t.member).post(`/api/cards/${x}/move`, { columnId: a, index: 0 }).expect(409);
    await h.as(t.member).post(`/api/cards/${x}/restore`).expect(200);
    expect((await titles(boardId))[0]).toEqual({ name: 'A', cards: ['y', 'x'], positions: [0, 1] });
  });

  it('reorders columns and refuses to delete a column with active cards', async () => {
    const { boardId, columns } = await h.board(t.owner, t.wsId, { columns: ['A', 'B', 'C'] });
    await h.as(t.member).post(`/api/columns/${columns[2].id}/move`, { index: 0 }).expect(200);
    expect((await titles(boardId)).map((c: { name: string }) => c.name)).toEqual(['C', 'A', 'B']);

    await h.card(t.member, boardId, columns[0].id, 'busy');
    const res = await h.as(t.member).del(`/api/columns/${columns[0].id}`).expect(409);
    expect(res.body.code).toBe('COLUMN_NOT_EMPTY');
    await h.as(t.member).del(`/api/columns/${columns[1].id}`).expect(204);
    expect((await titles(boardId)).map((c: { name: string }) => c.name)).toEqual(['C', 'A']);
  });

  it('rejects moving a card into a column of another board', async () => {
    const one = await h.board(t.owner, t.wsId);
    const two = await h.board(t.owner, t.wsId);
    const c = await h.card(t.member, one.boardId, one.columns[0].id);
    const res = await h.as(t.member).post(`/api/cards/${c}/move`, { columnId: two.columns[0].id, index: 0 }).expect(400);
    expect(res.body.code).toBe('INVALID_COLUMN');
  });

  it('handles concurrent moves without duplicate positions', async () => {
    const { boardId, columns } = await h.board(t.owner, t.wsId, { columns: ['A', 'B'] });
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await h.card(t.member, boardId, columns[0].id, `c${i}`));
    await Promise.all(ids.map((id, i) => h.as(t.member).post(`/api/cards/${id}/move`, { columnId: columns[i % 2].id, index: 0 }).expect(200)));
    for (const col of await titles(boardId)) {
      expect(col.positions).toEqual(col.positions.map((_: number, i: number) => i));
    }
  });

  it('updates card fields, including clearing them with null', async () => {
    const { boardId, columns } = await h.board(t.owner, t.wsId);
    const c = await h.card(t.member, boardId, columns[0].id);
    await h.as(t.member).patch(`/api/cards/${c}`, { dueDate: '2030-01-02T00:00:00.000Z', assigneeId: t.member2.id, description: '**hi**' }).expect(200);
    await h.as(t.member).patch(`/api/cards/${c}`, { dueDate: null, assigneeId: null }).expect(200);
    const card = await h.as(t.viewer).get(`/api/cards/${c}`).expect(200);
    expect(card.body).toMatchObject({ dueDate: null, assignee: null, description: '**hi**' });
    expect(card.body.permissions).toMatchObject({ canView: true, canEdit: false, canDelete: false, canComment: true });
  });
});
