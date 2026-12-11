import { expect, test } from '@playwright/test';
import { addCard, createWorkspaceAndBoard, register } from './helpers';

test('board is usable at this viewport and cards can be moved without dragging', async ({ page }) => {
  await register(page, 'Di động');
  await createWorkspaceAndBoard(page, 'Nhóm di động', 'Board nhỏ');
  await addCard(page, 'Cần làm', 'Việc trên điện thoại');

  // No horizontal overflow on the page itself; only the kanban strip scrolls.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  await page.getByTestId('card').filter({ hasText: 'Việc trên điện thoại' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Cột').selectOption({ label: 'Hoàn thành' });
  await dialog.getByLabel('Hạn chốt').fill('2030-05-20');
  await dialog.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await expect(page.getByTestId('column-Hoàn thành').getByTestId('card').filter({ hasText: 'Việc trên điện thoại' })).toBeVisible();
  await page.screenshot({ path: `test-results/board-${test.info().project.name}.png` });
});
