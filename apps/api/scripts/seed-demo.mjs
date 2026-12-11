// Tạo dữ liệu demo qua API đang chạy: 4 tài khoản (Owner/Admin/Member/Viewer) trong một workspace có board mẫu.
// Chạy lại an toàn: tài khoản đã có thì đăng nhập, workspace đã có thì bỏ qua.
import { PrismaClient } from '@prisma/client';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'TaskFlow@2026';
const WS_NAME = 'TaskFlow Demo';

const people = [
  { key: 'owner', email: 'owner@taskflow.local', name: 'Olivia Owner' },
  { key: 'admin', email: 'admin@taskflow.local', name: 'An Admin', role: 'ADMIN' },
  { key: 'member', email: 'member@taskflow.local', name: 'Minh Member', role: 'MEMBER' },
  { key: 'viewer', email: 'viewer@taskflow.local', name: 'Vy Viewer', role: 'VIEWER' },
];

async function call(method, path, body, token, attempt = 0) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 429 && attempt < 10) {
    const wait = Number(res.headers.get('retry-after')) || 10;
    console.log(`Bị giới hạn tần suất, chờ ${wait}s...`);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return call(method, path, body, token, attempt + 1);
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const login = async (p) => (await call('POST', '/auth/login', { email: p.email, password: PASSWORD })).accessToken;

async function signIn(p) {
  try {
    return await login(p);
  } catch (e) {
    if (e.status !== 401) throw e;
    await call('POST', '/auth/register', { email: p.email, name: p.name, password: PASSWORD, locale: 'vi' });
    // Demo accounts skip the email link: mark them verified directly so they can create workspaces and accept invites.
    const prisma = new PrismaClient();
    try {
      await prisma.user.updateMany({ where: { email: p.email, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
    } finally {
      await prisma.$disconnect();
    }
    return login(p);
  }
}

const tokens = {};
for (const p of people) tokens[p.key] = await signIn(p);

const SIDE_NAME = 'Nhóm Thiết Kế';
const ownerWs = await call('GET', '/workspaces', null, tokens.owner);
const existing = ownerWs.find((w) => w.name === WS_NAME);
const sideDone = (await call('GET', '/workspaces', null, tokens.admin)).find((w) => w.name === SIDE_NAME);
if (existing && sideDone) {
  console.log(`Dữ liệu demo đã có sẵn, bỏ qua bước tạo.`);
  printAccounts();
  process.exit(0);
}
// Lần chạy trước dừng giữa chừng: xóa phần đã tạo dở rồi tạo lại từ đầu.
if (existing) await call('DELETE', `/workspaces/${existing.id}`, { confirmName: WS_NAME }, tokens.owner);
if (sideDone) await call('DELETE', `/workspaces/${sideDone.id}`, { confirmName: SIDE_NAME }, tokens.admin);

const due = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

async function makeWorkspace(name, ownerKey, members) {
  const ws = await call('POST', '/workspaces', { name }, tokens[ownerKey]);
  for (const [key, role] of members) {
    const { token } = await call('POST', `/workspaces/${ws.id}/invites`, { role, maxUses: 1 }, tokens[ownerKey]);
    await call('POST', `/invites/${token}/accept`, null, tokens[key]);
  }
  const ids = {};
  for (const m of await call('GET', `/workspaces/${ws.id}/members`, null, tokens[ownerKey])) ids[m.email.split('@')[0]] = m.userId;
  return { ws, ids };
}

async function makeBoard(wsId, by, def) {
  const created = await call('POST', `/workspaces/${wsId}/boards`, {
    name: def.name, description: def.description, visibility: def.visibility ?? 'WORKSPACE', columns: def.columns.map((c) => c.name),
  }, tokens[by]);
  const { columns } = await call('GET', `/boards/${created.id}`, null, tokens[by]);
  for (const [i, col] of def.columns.entries()) {
    for (const c of col.cards ?? []) {
      const { comments, archived, by: cardBy, ...fields } = c;
      const card = await call('POST', `/boards/${created.id}/cards`, { columnId: columns[i].id, ...fields }, tokens[cardBy ?? by]);
      for (const [who, text] of comments ?? []) await call('POST', `/cards/${card.id}/comments`, { body: text }, tokens[who]);
      if (archived) await call('POST', `/cards/${card.id}/archive`, null, tokens[cardBy ?? by]);
    }
  }
  return created;
}

// Workspace chính: Owner tạo, đủ 4 vai trò.
const main = await makeWorkspace(WS_NAME, 'owner', [['admin', 'ADMIN'], ['member', 'MEMBER'], ['viewer', 'VIEWER']]);
const u = main.ids;
await makeBoard(main.ws.id, 'owner', {
  name: 'Ra mắt sản phẩm',
  description: 'Theo dõi các việc cần làm trước ngày ra mắt.',
  columns: [
    { name: 'Cần làm', cards: [
      { title: 'Viết tài liệu hướng dẫn sử dụng', priority: 'MEDIUM', assigneeId: u.member, dueDate: due(7),
        description: '## Mục tiêu\n- Hướng dẫn cài đặt\n- Giải thích **phân quyền**\n- Ảnh chụp màn hình', comments: [['member', 'Mình nhận phần này, xong trong tuần.'], ['owner', 'Nhớ thêm phần link mời nhé.']] },
      { title: 'Thiết kế trang giới thiệu', priority: 'LOW', dueDate: due(14) },
      { title: 'Chuẩn bị email thông báo', priority: 'MEDIUM', assigneeId: u.admin, dueDate: due(10), by: 'admin' },
      { title: 'Dịch giao diện sang tiếng Anh', priority: 'LOW', assigneeId: u.member, by: 'member' },
    ] },
    { name: 'Đang làm', cards: [
      { title: 'Kiểm thử phân quyền', priority: 'HIGH', assigneeId: u.admin, dueDate: due(2),
        description: 'Kiểm tra Viewer **không** sửa được thẻ, Member không xem được audit log.', comments: [['admin', 'Đã xong phần Viewer, còn Member.']] },
      { title: 'Sửa lỗi kéo thả trên tablet', priority: 'URGENT', assigneeId: u.member, dueDate: due(-1), by: 'member',
        description: 'Thẻ bị nhảy khi kéo nhanh trên iPad.', comments: [['owner', 'Ưu tiên cao, đã quá hạn.']] },
      { title: 'Cấu hình máy chủ production', priority: 'HIGH', assigneeId: u.owner, dueDate: due(3) },
    ] },
    { name: 'Hoàn thành', cards: [
      { title: 'Thiết lập dự án', priority: 'MEDIUM', assigneeId: u.owner },
      { title: 'Thiết kế cơ sở dữ liệu', priority: 'HIGH', assigneeId: u.admin, by: 'admin' },
      { title: 'Bản nháp logo cũ', priority: 'LOW', archived: true },
    ] },
  ],
});
await makeBoard(main.ws.id, 'member', {
  name: 'Marketing',
  columns: [
    { name: 'Ý tưởng', cards: [{ title: 'Bài viết blog giới thiệu', priority: 'LOW', assigneeId: u.member }, { title: 'Video demo 2 phút', priority: 'MEDIUM' }] },
    { name: 'Đang viết', cards: [{ title: 'Bài đăng mạng xã hội', priority: 'MEDIUM', assigneeId: u.member, dueDate: due(5) }] },
    { name: 'Đã đăng', cards: [] },
  ],
});
await makeBoard(main.ws.id, 'admin', {
  name: 'Ghi chú riêng của Admin', visibility: 'PRIVATE',
  columns: [{ name: 'Việc riêng', cards: [{ title: 'Rà soát lại quyền thành viên', priority: 'MEDIUM' }] }],
});

// Workspace thứ hai do Admin làm chủ, Owner chỉ là Member: để thử chuyển workspace và vai trò khác nhau.
const side = await makeWorkspace(SIDE_NAME, 'admin', [['owner', 'MEMBER'], ['viewer', 'VIEWER']]);
await makeBoard(side.ws.id, 'admin', {
  name: 'Bộ nhận diện',
  columns: [
    { name: 'Cần làm', cards: [{ title: 'Bảng màu chính', priority: 'MEDIUM', assigneeId: side.ids.owner }] },
    { name: 'Xong', cards: [{ title: 'Font chữ', priority: 'LOW' }] },
  ],
});
// Một link mời còn hiệu lực để thử tính năng sao chép link.
await call('POST', `/workspaces/${main.ws.id}/invites`, { role: 'MEMBER', expiresInDays: 7, maxUses: 5 }, tokens.owner);

console.log(`Đã tạo 2 workspace, 4 board và dữ liệu mẫu.`);
printAccounts();

function printAccounts() {
  console.log(`\nMật khẩu chung: ${PASSWORD}`);
  for (const p of people) console.log(`  ${(p.role ?? 'OWNER').padEnd(6)}  ${p.email}`);
}
