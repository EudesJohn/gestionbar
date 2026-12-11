import { expect, test } from '@playwright/test';

test('stock values lead the dashboard and follow the selected manager into the account', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bonjour, Eudes' })).toBeVisible();
  const cards = page.locator('main .stat-card');
  await expect(cards.nth(0)).toContainText('Valeur du stock Sobebra');
  await expect(cards.nth(0).locator('.stat-value')).toHaveText('5 000 000FCFA');
  await expect(cards.nth(1)).toContainText('Valeur du stock Autres produits');
  await expect(cards.nth(1).locator('.stat-value')).toHaveText('5 000 000FCFA');
  const stock = page.getByRole('region', { name: 'Stock actuel du gérant', exact: true });
  await expect(stock).toContainText('Solde actuel');
  await page.getByLabel('Compte à consulter', { exact: true }).selectOption('demo-manager');
  const selectedValues = await stock.locator('.stat-value').allTextContents();
  await stock.getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await expect(page.getByLabel('Compte à consulter', { exact: true })).toHaveValue('demo-manager');
  await expect(page.getByRole('region', { name: 'Stock actuel du gérant', exact: true }).locator('.stat-value')).toHaveText(selectedValues);
  await page.getByRole('navigation').getByRole('button', { name: 'Tableau de bord', exact: true }).click();
  await expect(page.getByLabel('Compte à consulter', { exact: true })).toHaveValue('demo-manager');
  const date = page.getByLabel('Date du tableau de bord', { exact: true });
  await date.fill('2026-01-01');
  await expect(stock.locator('.stat-value')).toHaveText(selectedValues);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const first = await stock.locator('.stat-card').nth(0).boundingBox();
    const second = await stock.locator('.stat-card').nth(1).boundingBox();
    expect(first?.y).toBe(second?.y);
  }
  await page.screenshot({ path: 'test-results/manager-stock-mobile.png', fullPage: true });
});

test('a manager sees their stock first and unclassified history is explicit', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bonjour, Eudes' })).toBeVisible();
  await page.evaluate(async () => {
    const storage = await import('/src/lib/private-storage.ts' as string);
    const snapshot = await storage.readSnapshot('demo');
    snapshot.profile = snapshot.profiles.find((p: { id: string }) => p.id === 'demo-manager');
    snapshot.data.managerLedger = [{ id: 'old-stock', managerId: 'demo-manager', date: '2026-01-01', kind: 'entrust', merchandiseDelta: 2000000, sobebraDelta: 0, otherDelta: 0, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Ancien stock non classé' }];
    await storage.saveSnapshot('demo', snapshot);
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Bonjour, Robert' })).toBeVisible();
  await expect(page.getByLabel('Compte à consulter', { exact: true })).toHaveCount(0);
  const stock = page.getByRole('region', { name: 'Stock actuel du gérant', exact: true });
  await expect(page.locator('main .stat-card').first()).toContainText('Valeur du stock Sobebra');
  await expect(stock).toContainText('2 000 000 FCFA de stock restent à répartir');
  await expect(stock).toContainText('montants déjà classés');
  await expect(stock.locator('.stat-card').nth(2)).toContainText('2 000 000');
});
