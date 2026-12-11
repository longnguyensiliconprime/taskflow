import { expect, test } from '@playwright/test';
import { addCard, center, createWorkspaceAndBoard, drag, mailLink, register } from './helpers';

test('owner builds a board, invites a viewer, and the audit log traces it', async ({ page, browser }) => {
  await register(page, 'Chủ Nhóm');
  await createWorkspaceAndBoard(page, 'Nhóm E2E', 'Sprint 1');

  for (const name of ['Cần làm', 'Đang làm', 'Hoàn thành']) await expect(page.getByTestId(`column-${name}`)).toBeVisible();
  await addCard(page, 'Cần làm', 'Viết đặc tả');
  await addCard(page, 'Cần làm', 'Thiết kế giao diện');

  // Drag a card to another column and check it survives a reload.
  const card = page.getByTestId('column-Cần làm').getByTestId('card').filter({ hasText: 'Viết đặc tả' });
  const target = page.getByTestId('column-Đang làm').locator('ol');
  await drag(page, await center(page, card), await center(page, target));
  await expect(page.getByTestId('column-Đang làm').getByTestId('card').filter({ hasText: 'Viết đặc tả' })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('column-Đang làm').getByTestId('card').filter({ hasText: 'Viết đặc tả' })).toBeVisible();
  await expect(page.getByTestId('column-Cần làm').getByTestId('card')).toHaveCount(1);

  // Reorder within a column.
  await addCard(page, 'Cần làm', 'Thẻ thứ hai');
  const second = page.getByTestId('column-Cần làm').getByTestId('card').filter({ hasText: 'Thẻ thứ hai' });
  const first = page.getByTestId('column-Cần làm').getByTestId('card').filter({ hasText: 'Thiết kế giao diện' });
  const firstBox = (await first.boundingBox())!;
  await drag(page, await center(page, second), { x: firstBox.x + firstBox.width / 2, y: firstBox.y + 4 });
  await expect(page.getByTestId('column-Cần làm').getByTestId('card').first()).toContainText('Thẻ thứ hai');
  await page.reload();
  await expect(page.getByTestId('column-Cần làm').getByTestId('card').first()).toContainText('Thẻ thứ hai');

  // Edit card details and comment with markdown; raw HTML must not render.
  await page.getByTestId('card').filter({ hasText: 'Viết đặc tả' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Độ ưu tiên').selectOption('URGENT');
  await dialog.getByRole('textbox', { name: 'Mô tả' }).fill('**Quan trọng** <img src=x onerror="window.__xss=1"> [link](javascript:alert(1))');
  await dialog.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Xem trước' }).click();
  await expect(dialog.locator('strong', { hasText: 'Quan trọng' })).toBeVisible();
  await expect(dialog.locator('img')).toHaveCount(0);
  await expect(dialog.locator('a[href^="javascript"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  await dialog.getByLabel('Viết bình luận… (hỗ trợ Markdown)').fill('Đã xem `v1`');
  await dialog.getByRole('button', { name: 'Gửi bình luận' }).click();
  await expect(dialog.getByTestId('comment').locator('code', { hasText: 'v1' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await expect(page.getByTestId('card').filter({ hasText: 'Viết đặc tả' })).toContainText('Khẩn cấp');

  // Create a viewer invite link and copy its value.
  const boardUrl = page.url();
  await page.getByRole('link', { name: 'Quay lại' }).click();
  await page.getByRole('link', { name: 'Thành viên' }).click();
  await page.getByLabel('Vai trò').selectOption('VIEWER');
  await page.getByRole('button', { name: 'Tạo link mời' }).click();
  const link = await page.getByLabel('invite link').inputValue();
  expect(link).toMatch(/\/invite\/[\w-]+$/);

  // The invitee signs up through the link and gets a read-only board.
  const ctx = await browser.newContext({ locale: 'vi-VN' });
  const viewer = await ctx.newPage();
  await viewer.goto(link);
  await expect(viewer).toHaveURL(/\/login\?next=/);
  await viewer.getByRole('link', { name: 'Đăng ký' }).click();
  await viewer.getByLabel('Tên hiển thị').fill('Người Xem');
  const viewerEmail = `viewer-${Date.now()}@e2e.test`;
  await viewer.getByLabel('Email').fill(viewerEmail);
  await viewer.getByLabel('Mật khẩu', { exact: true }).fill('Password123');
  await viewer.getByLabel('Nhập lại mật khẩu').fill('Password123');
  await viewer.getByRole('button', { name: 'Đăng ký' }).click();
  await expect(viewer.getByText('Nhóm E2E')).toBeVisible();
  // Unverified accounts cannot join yet.
  await viewer.getByRole('button', { name: 'Tham gia' }).click();
  await expect(viewer.getByText('Bạn cần xác thực email trước khi làm việc này.')).toBeVisible();
  await viewer.goto(await mailLink(viewerEmail, '/verify-email'));
  await expect(viewer.getByText('Email đã được xác thực.', { exact: false })).toBeVisible();
  await viewer.goto(new URL(link).pathname);
  await viewer.getByRole('button', { name: 'Tham gia' }).click();
  await expect(viewer.getByRole('heading', { name: 'Nhóm E2E' })).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Tạo board' })).toHaveCount(0);
  await expect(viewer.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
  await viewer.goto(new URL(boardUrl).pathname);
  await expect(viewer.getByText('Bạn chỉ có quyền xem và bình luận trên board này.')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Thêm thẻ' })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Thêm cột' })).toHaveCount(0);
  await viewer.getByTestId('card').filter({ hasText: 'Viết đặc tả' }).click();
  const vDialog = viewer.getByRole('dialog');
  await expect(vDialog.getByLabel('Tiêu đề', { exact: true })).toBeDisabled();
  await vDialog.getByLabel('Viết bình luận… (hỗ trợ Markdown)').fill('Viewer vẫn bình luận được');
  await vDialog.getByRole('button', { name: 'Gửi bình luận' }).click();
  await expect(vDialog.getByText('Viewer vẫn bình luận được')).toBeVisible();
  await ctx.close();

  // Owner sees everything in the audit log and can filter it.
  await page.getByRole('link', { name: 'Audit log' }).click();
  const list = page.getByTestId('audit-list');
  await expect(list.getByText('Tham gia qua link mời')).toBeVisible();
  await expect(list.getByText('Di chuyển thẻ').first()).toBeVisible();
  await expect(list.getByText('Cần làm → Đang làm')).toBeVisible();
  await expect(list.getByText('Độ ưu tiên: Trung bình → Khẩn cấp')).toBeVisible();
  await page.getByLabel('Loại').selectOption('comment');
  await expect(list.getByText('Thêm bình luận')).toHaveCount(2);
  await expect(list.getByText('Di chuyển thẻ')).toHaveCount(0);
  await page.getByLabel('Người thực hiện').selectOption({ label: 'Người Xem' });
  await expect(list.getByText('Thêm bình luận')).toHaveCount(1);
});

test('session survives a reload, language switches, logout ends the session', async ({ page }) => {
  await register(page, 'Phiên');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Workspace của bạn' })).toBeVisible();

  await page.getByLabel('Ngôn ngữ').selectOption('en');
  await expect(page.getByRole('heading', { name: 'Your workspaces' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your workspaces' })).toBeVisible();

  await page.getByRole('link', { name: 'Account' }).click();
  await expect(page.getByTestId('sessions').getByText('This session')).toBeVisible();
  await page.getByLabel('Language').selectOption('vi');
  await expect(page.getByRole('heading', { name: 'Tài khoản' })).toBeVisible();

  await page.getByRole('button', { name: 'Đăng xuất' }).first().click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
});

test('wrong password shows a translated error', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('nobody@e2e.test');
  await page.getByLabel('Mật khẩu').fill('wrong-password');
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByRole('alert')).toHaveText('Email hoặc mật khẩu không đúng.');
});
