import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import request from 'supertest';
import { config } from '../src/common/config';
import { cleanFilename } from '../src/attachments/file-types';
import { StorageService } from '../src/attachments/storage.service';
import { Harness, type TestUser } from './helpers';

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const PDF = Buffer.from('%PDF-1.4\n%test\n');

const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('Attachments', () => {
  let h: Harness;
  let t: Awaited<ReturnType<Harness['team']>>;
  let boardId: string;
  let columnId: string;
  let cardId: string;

  beforeAll(async () => {
    h = await Harness.create();
    t = await h.team();
    const b = await h.board(t.owner, t.wsId);
    boardId = b.boardId;
    columnId = b.columns[0].id;
    cardId = await h.card(t.member, boardId, columnId, 'With files');
  });
  afterAll(async () => {
    await h.close();
    await rm(config.uploadDir(), { recursive: true, force: true });
  });

  const upload = (u: Pick<TestUser, 'token'>, card: string, files: [Buffer, string][]) => {
    let req = h.http().post(`/api/cards/${card}/attachments`).set('Authorization', `Bearer ${u.token}`);
    for (const [buf, name] of files) req = req.attach('files', buf, name);
    return req;
  };
  const download = (u: Pick<TestUser, 'token'>, id: string, inline = false) =>
    h.http().get(`/api/attachments/${id}/content${inline ? '?inline=1' : ''}`).set('Authorization', `Bearer ${u.token}`).buffer(true).parse(binary);

  it('member uploads several files; everyone in the workspace can list and download', async () => {
    const res = await upload(t.member, cardId, [
      [PNG, 'pixel.png'],
      [Buffer.from('xin chào'), 'ghi chú.txt'],
    ]).expect(201);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toMatchObject({ filename: 'pixel.png', mimeType: 'image/png', size: PNG.length, previewable: true });
    expect(res.body[1]).toMatchObject({ filename: 'ghi chú.txt', previewable: false });

    for (const u of [t.owner, t.admin, t.member2, t.viewer]) {
      const list = await h.as(u).get(`/api/cards/${cardId}/attachments`).expect(200);
      expect(list.body.map((a: { filename: string }) => a.filename)).toEqual(['pixel.png', 'ghi chú.txt']);
    }
    const card = await h.as(t.viewer).get(`/api/cards/${cardId}`).expect(200);
    expect(card.body.attachments).toHaveLength(2);
    const board = await h.as(t.viewer).get(`/api/boards/${boardId}`).expect(200);
    const listed = board.body.columns.flatMap((c: { cards: { id: string; attachmentCount: number }[] }) => c.cards).find((c: { id: string }) => c.id === cardId);
    expect(listed.attachmentCount).toBe(2);

    const img = await download(t.viewer, res.body[0].id, true).expect(200);
    expect(Buffer.compare(img.body, PNG)).toBe(0);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['content-disposition']).toMatch(/^inline;/);
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(img.headers['content-security-policy']).toContain('sandbox');

    const txt = await download(t.viewer, res.body[1].id, true).expect(200);
    expect(txt.body.toString()).toBe('xin chào');
    // Non-previewable types always download, even when inline is requested.
    expect(txt.headers['content-disposition']).toMatch(/^attachment;/);
    expect(txt.headers['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent('ghi chú.txt')}`);

    expect(await h.auditActions(t.wsId)).toEqual(expect.arrayContaining(['attachment.uploaded']));
  });

  it('viewers cannot upload; outsiders get 404 on every route', async () => {
    const v = await upload(t.viewer, cardId, [[PNG, 'a.png']]).expect(403);
    expect(v.body.code).toBe('INSUFFICIENT_ROLE');
    const [a] = (await upload(t.member, cardId, [[PDF, 'doc.pdf']]).expect(201)).body;

    const o = await h.as(t.outsider).get(`/api/cards/${cardId}/attachments`).expect(404);
    expect(o.body.code).toBe('CARD_NOT_FOUND');
    await upload(t.outsider, cardId, [[PNG, 'a.png']]).expect(404);
    // The permission check runs before Multer, so a rejected upload never touches the disk.
    const tmp = `${config.uploadDir()}/.tmp`;
    await rm(tmp, { recursive: true, force: true });
    await upload(t.outsider, cardId, [[Buffer.alloc(2 * 1024 * 1024), 'big.txt']]).expect(404);
    await upload(t.viewer, cardId, [[Buffer.alloc(2 * 1024 * 1024), 'big.txt']]).expect(403);
    expect(existsSync(tmp)).toBe(false);
    const dl = await download(t.outsider, a.id).expect(404);
    expect(JSON.parse(dl.body.toString()).code).toBe('ATTACHMENT_NOT_FOUND');
    const del = await h.as(t.outsider).del(`/api/attachments/${a.id}`).expect(404);
    expect(del.body.code).toBe('ATTACHMENT_NOT_FOUND');
    await h.http().get(`/api/attachments/${a.id}/content`).expect(401);
  });

  it('files on a private board are hidden from members who cannot see the board', async () => {
    const priv = await h.board(t.owner, t.wsId, { visibility: 'PRIVATE' });
    const c = await h.card(t.owner, priv.boardId, priv.columns[0].id);
    const [a] = (await upload(t.owner, c, [[PNG, 'secret.png']]).expect(201)).body;
    await h.as(t.member).get(`/api/cards/${c}/attachments`).expect(404);
    await upload(t.member, c, [[PNG, 'x.png']]).expect(404);
    await download(t.member, a.id).expect(404);
    await h.as(t.member).del(`/api/attachments/${a.id}`).expect(404);
    await download(t.admin, a.id).expect(200);
  });

  it('delete: uploader and Admin+ only, never Viewer', async () => {
    const [mine] = (await upload(t.member, cardId, [[PNG, 'mine.png']]).expect(201)).body;
    const [other] = (await upload(t.member2, cardId, [[PNG, 'other.png']]).expect(201)).body;

    const list = await h.as(t.member).get(`/api/cards/${cardId}/attachments`).expect(200);
    const flags = Object.fromEntries(list.body.map((a: { id: string; canDelete: boolean }) => [a.id, a.canDelete]));
    expect(flags[mine.id]).toBe(true);
    expect(flags[other.id]).toBe(false);

    const r = await h.as(t.member).del(`/api/attachments/${other.id}`).expect(403);
    expect(r.body.code).toBe('INSUFFICIENT_ROLE');
    await h.as(t.viewer).del(`/api/attachments/${mine.id}`).expect(403);
    await h.as(t.member).del(`/api/attachments/${mine.id}`).expect(204);
    await h.as(t.admin).del(`/api/attachments/${other.id}`).expect(204);
    await download(t.member, mine.id).expect(404);

    // A demoted uploader can no longer delete their own file.
    const u = await h.user('Demoted');
    await h.join(t.wsId, t.owner, u, 'MEMBER');
    const [own] = (await upload(u, cardId, [[PNG, 'own.png']]).expect(201)).body;
    await h.as(t.owner).patch(`/api/workspaces/${t.wsId}/members/${u.id}`, { role: 'VIEWER' }).expect(200);
    await h.as(u).del(`/api/attachments/${own.id}`).expect(403);

    const actions = await h.auditActions(t.wsId);
    expect(actions.filter((a) => a === 'attachment.deleted')).toHaveLength(2);
  });

  it('rejects disallowed types and content that does not match the extension', async () => {
    const cases: [Buffer, string][] = [
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.svg'],
      [Buffer.from('<html><script>alert(1)</script></html>'), 'x.html'],
      [Buffer.from('<html><script>alert(1)</script></html>'), 'fake.png'],
      [Buffer.from('MZ\x90\x00'), 'tool.exe'],
      [Buffer.from([0x00, 0x01, 0x02, 0xff]), 'binary.txt'],
      [PNG, 'noext'],
    ];
    for (const [buf, name] of cases) {
      const r = await upload(t.member, cardId, [[buf, name]]);
      expect([r.status, r.body.code, name]).toEqual([400, 'FILE_TYPE_NOT_ALLOWED', name]);
    }
    // One bad file rejects the whole batch.
    const before = await h.prisma.attachment.count({ where: { cardId } });
    await upload(t.member, cardId, [
      [PNG, 'ok.png'],
      [Buffer.from('nope'), 'bad.png'],
    ]).expect(400);
    expect(await h.prisma.attachment.count({ where: { cardId } })).toBe(before);
    await upload(t.member, cardId, []).expect(400);
  });

  it('sanitises file names and stores files under server-generated keys', async () => {
    expect(cleanFilename('../../etc/passwd.txt')).toBe('.._.._etc_passwd.txt');
    expect(cleanFilename('a\\b\u0000\u001f.txt')).toBe('a_b.txt');
    expect(cleanFilename(Buffer.from('tệp.txt').toString('latin1'))).toBe('tệp.txt');
    expect(cleanFilename('   ')).toBe('file');
    expect(cleanFilename(`${'x'.repeat(300)}.pdf`)).toHaveLength(200);

    const [a] = (await upload(t.member, cardId, [[Buffer.from('hi'), 'pass"wd.txt']]).expect(201)).body;
    expect(a.filename).toBe('pass"wd.txt');
    const row = await h.prisma.attachment.findUniqueOrThrow({ where: { id: a.id } });
    expect(row.storageKey).toMatch(new RegExp(`^${t.wsId}/${boardId}/${cardId}/[0-9a-f-]{36}$`));
    const res = await download(t.member, a.id).expect(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="pass_wd\.txt"/);
  });

  it('enforces the per-file size limit', async () => {
    const big = Buffer.alloc(config.maxFileBytes() + 1, 0x41);
    const r = await upload(t.member, cardId, [[big, 'big.txt']]).expect(413);
    expect(r.body.code).toBe('FILE_TOO_LARGE');
  });

  it('enforces the workspace quota', async () => {
    const prev = process.env.WORKSPACE_QUOTA_MB;
    const used = (await h.prisma.attachment.aggregate({ where: { workspaceId: t.wsId }, _sum: { size: true } }))._sum.size ?? 0;
    process.env.WORKSPACE_QUOTA_MB = String((used + 100) / (1024 * 1024));
    try {
      await upload(t.member, cardId, [[Buffer.alloc(60, 0x41), 'a.txt']]).expect(201);
      const r = await upload(t.member, cardId, [[Buffer.alloc(60, 0x41), 'b.txt']]).expect(413);
      expect(r.body.code).toBe('WORKSPACE_QUOTA_EXCEEDED');
    } finally {
      process.env.WORKSPACE_QUOTA_MB = prev;
    }
  });

  it('removes files from disk when the card, board or workspace is deleted', async () => {
    const storage = h.app.get(StorageService);
    const c = await h.card(t.member, boardId, columnId, 'Temp');
    const [a] = (await upload(t.member, c, [[PNG, 'gone.png']]).expect(201)).body;
    const path = storage.path((await h.prisma.attachment.findUniqueOrThrow({ where: { id: a.id } })).storageKey);
    expect(existsSync(path)).toBe(true);
    await h.as(t.member).del(`/api/cards/${c}`).expect(204);
    expect(existsSync(path)).toBe(false);

    const other = await h.as(t.owner).post('/api/workspaces', { name: 'Throwaway' }).expect(201);
    const b = await h.board(t.owner, other.body.id);
    const c2 = await h.card(t.owner, b.boardId, b.columns[0].id);
    const [a2] = (await upload(t.owner, c2, [[PNG, 'ws.png']]).expect(201)).body;
    const path2 = storage.path((await h.prisma.attachment.findUniqueOrThrow({ where: { id: a2.id } })).storageKey);
    await h.as(t.owner).del(`/api/workspaces/${other.body.id}`, { confirmName: 'Throwaway' });
    expect(await h.prisma.attachment.count({ where: { id: a2.id } })).toBe(0);
    expect(existsSync(path2)).toBe(false);
  });

  it('works with API tokens: read tokens download, only write tokens upload', async () => {
    const read = (await h.as(t.member).post('/api/me/tokens', { name: 'r', scope: 'READ', expiresInDays: 1 }).expect(201)).body.token;
    const write = (await h.as(t.member).post('/api/me/tokens', { name: 'w', scope: 'WRITE', expiresInDays: 1 }).expect(201)).body.token;
    await h.as({ token: read }).get(`/api/cards/${cardId}/attachments`).expect(200);
    await upload({ token: read }, cardId, [[PNG, 'r.png']]).expect(403);
    await upload({ token: write }, cardId, [[PNG, 'w.png']]).expect(201);
  });
});
