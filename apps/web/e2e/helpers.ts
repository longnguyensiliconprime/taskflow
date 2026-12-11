import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'Password123';
const slug = (s: string) => s.normalize('NFD').replace(/[^a-zA-Z0-9]+/g, '').toLowerCase() || 'user';
export const uniqueEmail = (name: string) => `${slug(name)}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@e2e.test`;

export async function register(page: Page, name: string, email = uniqueEmail(name)) {
  await page.goto('/register');
  await page.getByLabel('Tên hiển thị').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Nhập lại mật khẩu').fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng ký' }).click();
  await expect(page.getByRole('heading', { name: 'Workspace của bạn' })).toBeVisible();
  return email;
}

export async function createWorkspaceAndBoard(page: Page, ws: string, board: string) {
  await page.getByRole('button', { name: 'Tạo workspace' }).click();
  await page.getByLabel('Tên workspace').fill(ws);
  await page.getByRole('button', { name: 'Tạo', exact: true }).click();
  await expect(page.getByRole('heading', { name: ws })).toBeVisible();
  await page.getByRole('button', { name: 'Tạo board' }).click();
  await page.getByLabel('Tên board').fill(board);
  await page.getByRole('button', { name: 'Tạo', exact: true }).click();
  await expect(page.getByRole('heading', { name: board })).toBeVisible();
}

export async function addCard(page: Page, column: string, title: string) {
  const col = page.getByTestId(`column-${column}`);
  await col.getByRole('button', { name: 'Thêm thẻ' }).click();
  await col.getByLabel('Tiêu đề thẻ').fill(title);
  await col.getByLabel('Tiêu đề thẻ').press('Enter');
  await expect(col.getByTestId('card').filter({ hasText: title })).toBeVisible();
  await col.getByLabel('Tiêu đề thẻ').press('Escape');
}

/** Real mouse drag in small steps so dnd-kit's activation distance and collision detection kick in. */
export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 10, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 20 });
  await page.waitForTimeout(150);
  await page.mouse.up();
}

export const center = async (page: Page, locator: ReturnType<Page['locator']>) => {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
