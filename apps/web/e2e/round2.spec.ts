import { expect, test, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addCard, createWorkspaceAndBoard, mailLink, PASSWORD, register, uniqueEmail, verifyEmail } from './helpers';

const API = 'http://localhost:3100/api';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5b1e6a30000000049454e44ae426082', 'hex');

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
}

test('email verification, forgot/reset password and temporary lockout', async ({ page }) => {
  const email = await register(page, 'Khôi Phục', uniqueEmail('khoiphuc'), { verify: false });
  await expect(page.getByTestId('verify-banner')).toBeVisible();

  // Unverified accounts can sign in but cannot create anything.
  await page.getByRole('button', { name: 'Tạo workspace' }).click();
  await page.getByLabel('Tên workspace').fill('Chưa được');
  await page.getByRole('button', { name: 'Tạo', exact: true }).click();
  await expect(page.getByText('Bạn cần xác thực email trước khi làm việc này.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Hủy' }).click();

  await verifyEmail(page, email);
  await page.getByRole('button', { name: 'Đăng xuất' }).first().click();
  await expect(page).toHaveURL(/\/login/);

  // Forgot password → email link → new password; the token is removed from the address bar.
  await page.getByRole('link', { name: 'Quên mật khẩu?' }).click();
  await expect(page.getByRole('heading', { name: 'Quên mật khẩu' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Gửi link đặt lại' }).click();
  await expect(page.getByRole('status')).toContainText(email);
  await page.goto(await mailLink(email, '/reset-password'));
  await expect(page).toHaveURL(/\/reset-password$/);
  await page.getByLabel('Mật khẩu mới').fill('NewPassw0rd!');
  await page.getByLabel('Nhập lại mật khẩu').fill('NewPassw0rd!');
  await page.getByRole('button', { name: 'Đặt mật khẩu' }).click();
  await expect(page.getByRole('status')).toContainText('Đã đặt mật khẩu mới');

  await signIn(page, email, PASSWORD);
  await expect(page.getByRole('alert')).toHaveText('Email hoặc mật khẩu không đúng.');
  await signIn(page, email, 'NewPassw0rd!');
  await expect(page.getByRole('heading', { name: 'Workspace của bạn' })).toBeVisible();
  await page.getByRole('button', { name: 'Đăng xuất' }).first().click();

  // Five wrong passwords lock the account; even the right password is refused while locked.
  for (let i = 0; i < 5; i++) {
    await signIn(page, email, `wrong-${i}-password`);
    await expect(page.getByRole('alert')).toBeVisible();
  }
  await signIn(page, email, 'NewPassw0rd!');
  await expect(page.getByRole('alert')).toContainText('Tài khoản tạm khóa');
});

test('two people on one board: presence, live updates, attachments, overwrite notices, access loss', async ({ page, browser }) => {
  await register(page, 'Chủ Board');
  await createWorkspaceAndBoard(page, 'Nhóm Live', 'Board Live');
  const boardPath = new URL(page.url()).pathname;

  await page.getByRole('link', { name: 'Quay lại' }).click();
  await page.getByRole('link', { name: 'Thành viên' }).click();
  await page.getByLabel('Vai trò').selectOption('MEMBER');
  await page.getByRole('button', { name: 'Tạo link mời' }).click();
  const invite = new URL(await page.getByLabel('invite link').inputValue()).pathname;

  const ctx = await browser.newContext({ locale: 'vi-VN' });
  const other = await ctx.newPage();
  const otherEmail = await register(other, 'Thành Viên');
  await other.goto(invite);
  await other.getByRole('button', { name: 'Tham gia' }).click();
  await expect(other.getByRole('heading', { name: 'Nhóm Live' })).toBeVisible();

  await page.goto(boardPath);
  await other.goto(boardPath);
  await expect(page.getByTestId('rt-status')).toHaveAttribute('data-status', 'online');
  await expect(other.getByTestId('rt-status')).toHaveAttribute('data-status', 'online');
  await expect(page.getByTestId('presence')).toHaveAttribute('aria-label', /Thành Viên/);
  await expect(other.getByTestId('presence')).toHaveAttribute('aria-label', /Chủ Board/);

  // A card created by one person appears for the other without a reload.
  await addCard(page, 'Cần làm', 'Thẻ realtime');
  const otherCard = other.getByTestId('column-Cần làm').getByTestId('card').filter({ hasText: 'Thẻ realtime' });
  await expect(otherCard).toBeVisible();

  // The member attaches files; the owner's board shows the count live.
  await otherCard.click();
  const md = other.getByRole('dialog');
  await md.getByTestId('attachment-input').setInputFiles([
    { name: 'anh.png', mimeType: 'image/png', buffer: PNG },
    { name: 'ghi chú.txt', mimeType: 'text/plain', buffer: Buffer.from('xin chào') },
  ]);
  await expect(md.getByTestId('attachment')).toHaveCount(2);
  await expect(md.getByTestId('attachment').first()).toContainText('anh.png');
  await expect(page.getByTestId('card').filter({ hasText: 'Thẻ realtime' }).getByLabel('Tệp đính kèm')).toHaveText('2');

  await md.getByTestId('attachment-input').setInputFiles({ name: 'x.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg onload="alert(1)"/>') });
  await expect(other.getByText('Loại tệp không được phép hoặc nội dung không khớp đuôi tệp.')).toBeVisible();
  await expect(md.getByTestId('attachment')).toHaveCount(2);

  await md.getByTestId('attachments').getByRole('button', { name: 'Xem trước' }).first().click();
  const preview = other.getByRole('dialog', { name: 'anh.png' });
  await expect(preview.locator('img')).toBeVisible();
  expect(await preview.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await preview.getByRole('button', { name: 'Đóng' }).click();

  // Both edit the title. The owner saves first; the member is told the card changed, saves anyway (last writer wins),
  // and both sides are told who overwrote whom.
  await page.getByTestId('card').filter({ hasText: 'Thẻ realtime' }).click();
  const od = page.getByRole('dialog');
  await md.getByLabel('Tiêu đề', { exact: true }).fill('Tiêu đề của thành viên');
  await od.getByLabel('Tiêu đề', { exact: true }).fill('Tiêu đề của chủ');
  await od.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  await expect(md.getByTestId('stale-banner')).toBeVisible();
  await md.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(other.getByText(/ghi đè chỉnh sửa mới hơn của Chủ Board \(Tiêu đề\)/)).toBeVisible();
  await expect(page.getByText(/Thành Viên vừa ghi đè thay đổi của bạn \(Tiêu đề\)/)).toBeVisible();
  await expect(od.getByLabel('Tiêu đề', { exact: true })).toHaveValue('Tiêu đề của thành viên');
  await od.getByRole('button', { name: 'Đóng' }).click();
  await md.getByRole('button', { name: 'Đóng' }).first().click();

  // Removing the member pushes them off the board immediately.
  await page.getByRole('link', { name: 'Quay lại' }).click();
  await page.getByRole('link', { name: 'Thành viên' }).click();
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId(`member-${otherEmail}`).getByRole('button', { name: 'Xóa khỏi workspace' }).click();
  await expect(other.getByText('Bạn không còn quyền xem board này.')).toBeVisible();
  await expect(other).not.toHaveURL(new RegExp(boardPath));
  await ctx.close();
});

test('signing out other devices disconnects their live board and signs them out', async ({ page, browser }) => {
  const email = await register(page, 'Hai Thiết Bị');
  await createWorkspaceAndBoard(page, 'Nhóm Thiết Bị', 'Board Thiết Bị');
  await expect(page.getByTestId('rt-status')).toHaveAttribute('data-status', 'online');

  const ctx = await browser.newContext({ locale: 'vi-VN' });
  const second = await ctx.newPage();
  await signIn(second, email, PASSWORD);
  await expect(second.getByRole('heading', { name: 'Workspace của bạn' })).toBeVisible();
  await second.getByRole('link', { name: 'Tài khoản' }).click();
  await second.getByRole('button', { name: 'Đăng xuất mọi thiết bị khác' }).click();

  await expect(page).toHaveURL(/\/login/);
  await ctx.close();
});

test('personal API tokens and signed webhooks', async ({ page, request }) => {
  const received: { headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;

  try {
    await register(page, 'Tích Hợp');
    await createWorkspaceAndBoard(page, 'Nhóm Tích Hợp', 'Board API');
    const boardId = new URL(page.url()).pathname.split('/b/')[1];

    // Webhook: create, secret shown once, ping is signed with it.
    await page.getByRole('link', { name: 'Quay lại' }).click();
    await page.getByRole('link', { name: 'Webhook' }).click();
    await page.getByRole('button', { name: 'Thêm webhook' }).click();
    const form = page.getByRole('dialog');
    await form.getByLabel('URL nhận').fill(`http://127.0.0.1:${port}/hook`);
    await form.getByRole('button', { name: 'Lưu', exact: true }).click();
    const secret = await page.getByTestId('webhook-secret').getByRole('textbox').inputValue();
    expect(secret).toMatch(/^whsec_/);
    await page.getByRole('button', { name: 'Gửi thử' }).click();
    await expect.poll(() => received.length).toBeGreaterThan(0);
    const ping = received[0];
    expect(ping.headers['x-taskflow-event']).toBe('ping');
    const [, ts, sig] = String(ping.headers['x-taskflow-signature']).match(/^t=(\d+),v1=([0-9a-f]+)$/)!;
    expect(createHmac('sha256', secret).update(`${ts}.${ping.body}`).digest('hex')).toBe(sig);
    await page.reload();
    await expect(page.getByTestId('webhook-secret')).toHaveCount(0);

    // API token: create, use against the REST API, revoke.
    await page.getByRole('link', { name: 'Tài khoản' }).click();
    await page.getByLabel('Tên token').fill('Script CI');
    await page.getByLabel('Phạm vi').selectOption('WRITE');
    await page.getByRole('button', { name: 'Tạo token' }).click();
    const token = await page.getByTestId('new-token').getByRole('textbox').inputValue();
    expect(token).toMatch(/^tfp_/);
    const headers = { Authorization: `Bearer ${token}` };
    const board = await request.get(`${API}/boards/${boardId}`, { headers });
    expect(board.status()).toBe(200);
    const columnId = (await board.json()).columns[0].id;
    const created = await request.post(`${API}/boards/${boardId}/cards`, { headers, data: { columnId, title: 'Từ API token' } });
    expect(created.status()).toBe(201);
    expect((await request.get(`${API}/me/tokens`, { headers })).status()).toBe(403);

    // The card created through the token fires the subscribed webhook event.
    await expect.poll(() => received.some((r) => r.headers['x-taskflow-event'] === 'card.created')).toBe(true);
    const evt = JSON.parse(received.find((r) => r.headers['x-taskflow-event'] === 'card.created')!.body);
    expect(evt.data.card.title).toBe('Từ API token');

    page.once('dialog', (d) => void d.accept());
    await page.getByTestId('tokens').getByRole('button', { name: 'Thu hồi' }).click();
    await expect(page.getByTestId('tokens')).toContainText('Chưa có token nào.');
    expect((await request.get(`${API}/workspaces`, { headers })).status()).toBe(401);

    // Delivery history lists both deliveries as successful.
    await page.goBack();
    await page.getByRole('button', { name: 'Lịch sử gửi' }).click();
    const history = page.getByRole('dialog');
    await expect(history.getByTestId('delivery')).toHaveCount(2);
    await expect(history.getByTestId('delivery').filter({ hasText: 'Thành công' })).toHaveCount(2);
  } finally {
    server.close();
  }
});
