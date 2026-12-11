import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

async function clickBlocked(page: Page, button: Locator) {
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function preparePoint(page: Page, options: { total?: number; manager?: boolean; closed?: boolean; creditAllowed?: boolean } = {}) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bonjour, Eudes' })).toBeVisible();
  await page.evaluate(async options => {
    const storage = await import('/src/lib/private-storage.ts' as string);
    const snapshot = await storage.readSnapshot('demo');
    const format = await import('/src/lib/format.ts' as string);
    const date = format.today();
    const managerId = options.manager ? 'demo-manager' : 'demo-admin';
    if (options.manager) snapshot.profile = snapshot.profiles.find((account: { id: string }) => account.id === managerId);
    else { snapshot.profile.name = 'admin'; snapshot.profiles.find((account: { id: string }) => account.id === managerId).name = 'admin'; }
    const employee = snapshot.data.employees[0];
    snapshot.data.employees = [employee];
    snapshot.data.settings.creditAllowed = options.creditAllowed ?? true;
    snapshot.data.sheets = [{ ...snapshot.data.sheets[0], id: 'receipt', employeeId: employee.id, managerId, date, mode: 'amount', entrySource: 'daily_receipt', merchandiseValue: options.total ?? 60000, cash: options.total ?? 60000, momo: 0, shortage: 0, credit: 0, expense: 0, collectionStatus: 'recorded', collectionSheetId: 'receipt', lines: [], status: 'validated' }];
    snapshot.data.attendance = [{ id: 'worked', employeeId: employee.id, date, status: 'worked', author: managerId, createdAt: new Date().toISOString() }];
    snapshot.data.managerLedger = [{ id: 'old-stock', managerId, date, kind: 'entrust', merchandiseDelta: 55080, sobebraDelta: 0, otherDelta: 0, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Ancien stock non classé' }];
    snapshot.data.closures = options.closed ? [{ id: 'closed', date, closedAt: new Date().toISOString(), note: '' }] : [];
    snapshot.data.dailyManagerPoints = options.closed ? [{ id: 'point', managerId, date, total: 50000, sobebra: 49000, other: 1000, cash: 50000, momo: 0, shortage: 0, credit: 0, note: '', createdAt: new Date().toISOString() }] : [];
    await storage.saveSnapshot('demo', snapshot);
  }, options);
  await page.reload();
}

test('a real pointer click explains both stock blockers and never validates the point', async ({ page }) => {
  await preparePoint(page);
  await page.getByRole('button', { name: 'Point de la journée', exact: true }).click();
  const point = page.getByRole('dialog', { name: 'Point de la journée', exact: true });
  await point.getByLabel('Autres produits vendus (FCFA)', { exact: true }).fill('1000');
  const validate = point.getByRole('button', { name: 'Valider le point de la journée', exact: true });
  expect(await validate.evaluate(button => getComputedStyle(button).cursor)).toBe('pointer');
  await clickBlocked(page, validate);
  const feedback = page.getByRole('dialog', { name: 'Avant de continuer', exact: true });
  await expect(feedback).toContainText('55 080 FCFA');
  await expect(feedback).toContainText('4 920 FCFA');
  await expect(feedback.getByRole('heading', { name: 'Marchandise confiée insuffisante' })).toBeVisible();
  await expect(feedback.getByRole('heading', { name: 'Stock non réparti par famille' })).toBeVisible();
  await expect(feedback).toContainText('admin');
  await page.keyboard.press('Escape');
  await expect(validate).toBeFocused();
  const counts = await page.evaluate(async () => { const storage = await import('/src/lib/private-storage.ts' as string); const snapshot = await storage.readSnapshot('demo'); return [snapshot.data.dailyManagerPoints.length, snapshot.data.managerLedger.length]; });
  expect(counts).toEqual([0, 1]);
  await validate.press('Enter');
  await expect(feedback).toBeVisible();
});

test('correcting the selected account preserves the point draft and allows validation afterward', async ({ page }) => {
  await preparePoint(page, { total: 50000 });
  await page.getByRole('button', { name: 'Point de la journée', exact: true }).click();
  const point = page.getByRole('dialog', { name: 'Point de la journée', exact: true });
  await point.getByLabel('Autres produits vendus (FCFA)', { exact: true }).fill('1000');
  await point.getByLabel('Observation', { exact: true }).fill('Brouillon du point à conserver');
  await clickBlocked(page, point.getByRole('button', { name: 'Valider le point de la journée', exact: true }));
  await page.getByRole('dialog', { name: 'Avant de continuer', exact: true }).getByRole('button', { name: 'Répartir le stock de ce compte', exact: true }).click();
  const allocation = page.getByRole('dialog', { name: 'Répartir le solde non classé', exact: true });
  await expect(allocation).toBeVisible();
  await allocation.getByLabel('Part du solde non classé à attribuer à Sobebra (FCFA)', { exact: true }).fill('50080');
  await allocation.getByLabel('Motif de la répartition', { exact: true }).fill('Répartition selon inventaire réel');
  await expect(allocation.getByLabel('Part du solde non classé à attribuer à Sobebra (FCFA)', { exact: true })).toHaveValue('50080');
  await allocation.getByRole('button', { name: 'Enregistrer la répartition', exact: true }).click();
  await expect(allocation).not.toBeVisible();
  const workspace = page.getByRole('dialog', { name: 'Étape préalable · Compte du gérant', exact: true });
  await expect(workspace.getByLabel('Compte à consulter', { exact: true })).toHaveValue('demo-admin');
  await workspace.getByRole('button', { name: 'Revenir à ma saisie', exact: true }).click();
  await expect(point.getByLabel('Autres produits vendus (FCFA)', { exact: true })).toHaveValue('1000');
  await expect(point.getByLabel('Observation', { exact: true })).toHaveValue('Brouillon du point à conserver');
  await expect(point.getByRole('button', { name: 'Valider le point de la journée', exact: true })).toBeEnabled();
  await point.getByRole('button', { name: 'Valider le point de la journée', exact: true }).click();
  await expect(point).toContainText('Point de ce gérant validé');
});

test('a manager receives instructions to contact the administrator and no allocation action', async ({ page }) => {
  await preparePoint(page, { manager: true });
  await page.getByRole('button', { name: 'Point de la journée', exact: true }).click();
  const point = page.getByRole('dialog', { name: 'Point de la journée', exact: true });
  await point.getByLabel('Autres produits vendus (FCFA)', { exact: true }).fill('1000');
  await clickBlocked(page, point.getByRole('button', { name: 'Valider le point de la journée', exact: true }));
  const feedback = page.getByRole('dialog', { name: 'Avant de continuer', exact: true });
  await expect(feedback).toContainText('Demandez à l’administrateur');
  await expect(feedback.getByRole('button', { name: 'Répartir le stock de ce compte' })).toHaveCount(0);
  await feedback.getByRole('button', { name: 'Consulter mon compte', exact: true }).click();
  const workspace = page.getByRole('dialog', { name: 'Étape préalable · Compte du gérant', exact: true });
  await expect(workspace.getByRole('button', { name: 'Confier des casiers', exact: true })).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: 'Répartir le solde non classé', exact: true })).toHaveCount(0);
});

test('credit prerequisites can be corrected on a phone without losing receipt amounts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await preparePoint(page, { creditAllowed: false });
  await page.evaluate(async () => {
    const storage = await import('/src/lib/private-storage.ts' as string);
    const snapshot = await storage.readSnapshot('demo');
    snapshot.data.sheets = []; snapshot.data.attendance = [];
    await storage.saveSnapshot('demo', snapshot);
  });
  await page.reload();
  await page.getByRole('button', { name: 'Enregistrer le point d’une serveuse', exact: true }).click();
  const receipt = page.getByRole('dialog', { name: 'Point d’une serveuse', exact: true });
  await receipt.getByLabel('Situation de la serveuse', { exact: true }).selectOption('worked');
  await receipt.getByLabel('Cash remis (FCFA)', { exact: true }).fill('12345');
  await clickBlocked(page, receipt.getByRole('button', { name: 'Ajouter une dette client', exact: true }));
  const feedback = page.getByRole('dialog', { name: 'Avant de continuer', exact: true });
  await expect(feedback).toContainText('Crédits désactivés');
  expect(await feedback.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
  await feedback.getByRole('button', { name: 'Ouvrir les paramètres', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Étape préalable · Paramètres', exact: true });
  await settings.getByLabel('Ventes à crédit', { exact: true }).selectOption('yes');
  await settings.getByRole('button', { name: 'Enregistrer les paramètres', exact: true }).click();
  await settings.getByRole('button', { name: 'Revenir à ma saisie', exact: true }).click();
  await expect(receipt.getByLabel('Cash remis (FCFA)', { exact: true })).toHaveValue('12345');
  await receipt.getByRole('button', { name: 'Ajouter une dette client', exact: true }).click();
  await expect(receipt.getByLabel('Nom du client 1', { exact: true })).toBeVisible();
});

test('a closed day remains explainable with Space and links to its saved point', async ({ page }) => {
  await preparePoint(page, { closed: true });
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Fiche du jour', exact: true }).click();
  const button = page.getByRole('button', { name: 'Enregistrer le point d’une serveuse', exact: true });
  await button.focus();
  await button.press('Space');
  const feedback = page.getByRole('dialog', { name: 'Avant de continuer', exact: true });
  await expect(feedback).toContainText('Journée clôturée');
  await feedback.getByRole('button', { name: 'Consulter le point enregistré', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Point de la journée', exact: true })).toContainText('Point de ce gérant validé');
});

test('required fields get an explanation and a focused correction without losing the form', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Personnel', exact: true }).click();
  await page.getByRole('button', { name: 'Ajouter une serveuse', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Ajouter une serveuse', exact: true });
  await form.getByLabel('Téléphone', { exact: true }).fill('0100000107');
  await form.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  const feedback = page.getByRole('dialog', { name: 'Avant de continuer', exact: true });
  await expect(feedback).toContainText('Nom et prénoms');
  await expect(feedback).toContainText('champ obligatoire');
  await feedback.getByRole('button', { name: 'Corriger ce champ', exact: true }).click();
  await expect(form.getByLabel('Nom et prénoms', { exact: true })).toBeFocused();
  await expect(form.getByLabel('Téléphone', { exact: true })).toHaveValue('0100000107');
});

test('a deposit prerequisite opens the selected managers point when the administrator also has receipts', async ({ page }) => {
  await preparePoint(page, { total: 50000 });
  await page.evaluate(async () => {
    const storage = await import('/src/lib/private-storage.ts' as string);
    const snapshot = await storage.readSnapshot('demo');
    const template = snapshot.data.sheets[0];
    const employee = { ...snapshot.data.employees[0], id: 'other-employee', name: 'Serveuse du gérant' };
    snapshot.data.employees.push(employee);
    snapshot.data.sheets.push({ ...template, id: 'other-receipt', collectionSheetId: 'other-receipt', employeeId: employee.id, managerId: 'demo-manager', merchandiseValue: 7000, cash: 7000 });
    snapshot.data.attendance.push({ ...snapshot.data.attendance[0], id: 'other-worked', employeeId: employee.id });
    snapshot.data.managerLedger.push({ id: 'manager-stock', managerId: 'demo-manager', date: template.date, kind: 'entrust', merchandiseDelta: 10000, sobebraDelta: 10000, otherDelta: 0, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Marchandise confiée' });
    snapshot.data.managerLedger.push({ id: 'manager-cash', managerId: 'demo-manager', date: template.date, kind: 'collection', merchandiseDelta: 0, cashDelta: 7000, momoDelta: 0, employeeDebt: 0, sheetId: 'other-receipt', note: 'Cash réellement remis' });
    await storage.saveSnapshot('demo', snapshot);
  });
  await page.reload();
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await page.getByLabel('Compte à consulter', { exact: true }).selectOption('demo-manager');
  await page.getByRole('button', { name: 'Enregistrer un dépôt', exact: true }).click();
  const deposit = page.getByRole('dialog', { name: 'Dépôt au promoteur', exact: true });
  await deposit.getByLabel('Montant effectivement déposé (FCFA)', { exact: true }).fill('1000');
  await deposit.getByLabel('Référence / destinataire du dépôt', { exact: true }).fill('Dépôt à conserver');
  await clickBlocked(page, deposit.getByRole('button', { name: 'Valider l’opération', exact: true }));
  const feedback = page.getByRole('dialog', { name: 'Avant de continuer', exact: true });
  await expect(feedback).toContainText('Point à valider avant le dépôt');
  await feedback.getByRole('button', { name: 'Terminer le point de la journée', exact: true }).click();
  const point = page.getByRole('dialog', { name: 'Point de la journée', exact: true });
  await expect(point.getByLabel('Compte du gérant', { exact: true })).toHaveValue('demo-manager');
  await expect(point.locator('tfoot')).toContainText('7 000 FCFA');
  await point.getByRole('button', { name: 'Fermer', exact: true }).last().click();
  await expect(deposit.getByLabel('Montant effectivement déposé (FCFA)', { exact: true })).toHaveValue('1000');
  await expect(deposit.getByLabel('Référence / destinataire du dépôt', { exact: true })).toHaveValue('Dépôt à conserver');
});
