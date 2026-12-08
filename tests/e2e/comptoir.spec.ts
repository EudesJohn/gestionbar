import { expect, test } from '@playwright/test';

test('dashboard, navigation and document exports work', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bonjour, Eudes' })).toBeVisible();
  await expect(page.locator('.stat-value').first()).not.toContainText('0 FCFA');
  await page.screenshot({ path: 'test-results/dashboard-desktop.png', fullPage: true });
  const screens = [
    ['Fiche du jour', 'Fiche du jour'], ['Personnel', 'Votre équipe'],
    ['Catalogue produits', 'Catalogue produits'], ['Stock & inventaire', 'Stock & inventaire'], ['Compte du gérant', 'Compte du gérant'],
    ['Dettes & manquants', 'Dettes & manquants'], ['Salaires', 'Salaires'], ['Rapports', 'Rapports & performance'],
  ];
  for (const [nav, heading] of screens) {
    await page.getByRole('navigation').getByRole('button', { name: nav, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Rapport PDF', exact: true }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
  const [xlsx] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel', exact: true }).click()]);
  expect(xlsx.suggestedFilename()).toMatch(/\.xlsx$/);
  await page.getByRole('button', { name: 'Paramètres', exact: true }).click();
  await page.getByRole('button', { name: 'Journal d’activité', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Journal d’activité' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('repeated takes preserve physical stock and the daily point creates one shortage and supports a later product report', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Enregistrer une prise', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Serveuse', { exact: true }).selectOption({ label: 'Rose Akakpo' });
  await expect(dialog.getByLabel('Compte du gérant',{exact:true})).toHaveCount(0);
  await expect(dialog).toContainText('Gérant de cette fiche : Eudes Johnson');
  await dialog.getByLabel('Montant total des produits pris (FCFA)', { exact: true }).fill('60000');
  await dialog.getByRole('button', { name: 'Enregistrer les produits pris', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.getByRole('button', { name: 'Enregistrer une prise', exact: true }).click();
  const secondTake=page.getByRole('dialog',{name:'Nouvelle fiche journalière',exact:true});
  await secondTake.getByLabel('Serveuse',{exact:true}).selectOption({label:'Rose Akakpo'});
  await secondTake.getByLabel('Montant total des produits pris (FCFA)',{exact:true}).fill('40000');
  await secondTake.getByRole('button',{name:'Enregistrer les produits pris',exact:true}).click();
  await expect(secondTake).not.toBeVisible();
  await page.getByRole('button',{name:'Point de la journée',exact:true}).click();
  const point=page.getByRole('dialog',{name:'Point de la journée',exact:true});
  await expect(point).toContainText('100 000 FCFA');
  await point.getByLabel('Cash rapporté par Rose Akakpo (FCFA)',{exact:true}).fill('80000');
  await point.getByLabel('Mobile Money rapporté par Rose Akakpo (FCFA)',{exact:true}).fill('15000');
  await expect(point.locator('.calculation-result').filter({hasText:'Manquant de Rose Akakpo'})).toContainText('5 000 FCFA');
  await point.getByRole('button',{name:'Enregistrer le point de la journée',exact:true}).click();
  await expect(point).not.toBeVisible();
  await expect(page.getByRole('status')).toContainText('Point de la journée enregistré');
  await page.getByRole('navigation').getByRole('button', { name: 'Stock & inventaire', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Beaufort' }).locator('td').nth(1)).toHaveText('7 casiers 18 bouteilles');
  await expect(page.getByRole('row').filter({ hasText: 'Voddy' }).locator('td').nth(1)).toHaveText('100 unités');
  await page.getByRole('navigation').getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Point de la journée · Rose Akakpo' })).toContainText('80 000');
  await page.getByRole('navigation').getByRole('button', { name: 'Dettes & manquants', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: 'Rose Akakpo' });
  await expect(row).toContainText('5 000 FCFA');
  await row.getByRole('button', { name: 'Régulariser', exact: true }).click();
  await page.getByLabel('Montant remboursé (FCFA)', { exact: true }).fill('200');
  await page.getByRole('button', { name: 'Confirmer le remboursement', exact: true }).click();
  await expect(row).toContainText('4 800 FCFA');
  await page.reload();
  await page.getByRole('navigation').getByRole('button', { name: 'Dettes & manquants', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Rose Akakpo' })).toContainText('4 800 FCFA');
  await page.reload();
  await page.getByRole('button',{name:'Point de la journée',exact:true}).click();
  const pointAgain=page.getByRole('dialog',{name:'Point de la journée',exact:true});
  await expect(pointAgain).toContainText('Point de la journée enregistré et journée clôturée');
  await expect(pointAgain.getByRole('button',{name:'Enregistrer le point de la journée',exact:true})).toHaveCount(0);
  await pointAgain.getByLabel('Compléter le rapport quotidien des produits',{exact:true}).check();
  const voddyCount=pointAgain.getByLabel('Quantité totale vendue Voddy',{exact:true});
  await voddyCount.fill(String(Number(await voddyCount.inputValue())+100));
  await pointAgain.getByRole('button',{name:'Enregistrer le rapport produits',exact:true}).click();
  await expect(pointAgain).not.toBeVisible();
  await expect(page.locator('.product-statistics')).toContainText('Voddy');
  const [report]=await Promise.all([page.waitForEvent('download'),page.locator('.product-statistics').getByRole('button',{name:'Excel produits',exact:true}).click()]);
  const {default:ExcelJS}=await import('exceljs');const book=new ExcelJS.Workbook();await book.xlsx.readFile((await report.path())!);
  const values=book.getWorksheet('Totaux par produit')!.getRows(2,18)!.map(r=>r.values);
  expect(values.flatMap(r=>Array.isArray(r)?r:[]).some(value=>typeof value==='number'&&value>=100000)).toBe(true);
});

test('phone layout stays within viewport and supports forms', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bonjour, Eudes' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/dashboard-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Ouvrir le menu', exact: true }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Personnel', exact: true }).click();
  await page.getByRole('button', { name: 'Ajouter une serveuse', exact: true }).click();
  await page.getByLabel('Nom et prénoms', { exact: true }).fill('Test Mobile');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Test Mobile' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
