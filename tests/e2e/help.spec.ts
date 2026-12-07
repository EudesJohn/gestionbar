import { expect, test } from '@playwright/test';

test('context help explains a validation without submitting and links to the right manual chapter', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Nouvelle fiche', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Nouvelle fiche journalière', exact: true });
  await form.getByRole('button', { name: 'Aide : Valider la fiche', exact: true }).click();
  const explanation = page.getByRole('dialog', { name: 'Explication : Valider la fiche', exact: true });
  await expect(explanation).toBeVisible();
  await expect(explanation).toContainText('dettes');
  await expect(form).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  await explanation.getByRole('button', { name: 'Lire ce chapitre du manuel', exact: true }).click();
  const manual = page.getByRole('dialog', { name: 'Manuel d’utilisation', exact: true });
  await expect(manual.getByRole('heading', { name: 'Fiche du jour, ventes et manquants', exact: true })).toBeVisible();
  await manual.getByRole('button', { name: 'Fermer', exact: true }).click();
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: 'Aide : Cash remis', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Explication : Cash remis', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Explication : Cash remis', exact: true })).not.toBeVisible();
  await expect(form).toBeVisible();
});

test('searchable manual and contextual help work on phone and documents are real PDF and HTML', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Ouvrir le menu', exact: true }).click();
  await page.getByRole('button', { name: 'Aide & prise en main', exact: true }).click();
  const manual = page.getByRole('dialog', { name: 'Manuel d’utilisation', exact: true });
  await expect(manual.getByRole('navigation', { name: 'Chapitres du manuel' }).getByRole('button')).toHaveCount(15);
  await manual.getByRole('searchbox', { name: 'Rechercher dans le manuel', exact: true }).fill('échéance');
  await expect(manual.locator('.manual-result-count')).not.toContainText('0 chapitre');
  await manual.getByRole('searchbox', { name: 'Rechercher dans le manuel', exact: true }).fill('introuvable-xyz');
  await expect(manual.getByRole('heading', { name: 'Aucun chapitre trouvé', exact: true })).toBeVisible();
  await manual.getByRole('button', { name: 'Voir tous les chapitres', exact: true }).click();
  await manual.getByRole('button', { name: /Stock, livraisons et inventaires physiques/ }).click();
  await expect(manual.locator('.manual-article')).toContainText('242 bouteilles');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const pdf = await request.get('/manuel-utilisation.pdf');
  expect(pdf.ok()).toBe(true);
  expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
  const html = await request.get('/manuel-utilisation.html');
  expect(await html.text()).toContain('Retrouvez votre sujet');
});

test('each workspace exposes help on actions, form fields and figures', async ({ page }) => {
  await page.goto('/');
  const spaces = ['Tableau de bord', 'Fiche du jour', 'Personnel', 'Catalogue produits', 'Stock & inventaire', 'Compte du gérant', 'Dettes & manquants', 'Punitions', 'Salaires', 'Rapports'];
  for (const name of spaces) {
    await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name, exact: true }).click();
    await expect(page.locator('main .help-light').first()).toBeVisible();
    const uncovered = await page.locator('main button').evaluateAll(buttons => buttons.filter(button => !button.closest('.help-action, .help-tip') && !button.closest('dialog')).map(button => button.textContent?.trim() || button.getAttribute('aria-label')));
    expect(uncovered, `Actions sans aide sur ${name}`).toEqual([]);
  }
});
