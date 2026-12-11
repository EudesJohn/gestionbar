import { expect, test } from '@playwright/test';

test('context help explains a validation without submitting and links to the right manual chapter', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Enregistrer le point d’une serveuse', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Point d’une serveuse', exact: true });
  await form.getByLabel('Situation de la serveuse', { exact: true }).selectOption('worked');
  await form.getByRole('button', { name: 'Aide : Enregistrer et passer à la suivante', exact: true }).click();
  const explanation = page.getByRole('dialog', { name: 'Explication : Enregistrer et passer à la suivante', exact: true });
  await expect(explanation).toBeVisible();
  await expect(explanation).toContainText('dettes');
  await expect(form).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  await explanation.getByRole('button', { name: 'Lire ce chapitre du manuel', exact: true }).click();
  const manual = page.getByRole('dialog', { name: 'Manuel d’utilisation', exact: true });
  await expect(manual.getByRole('heading', { name: 'Fiche du jour, ventes et manquants', exact: true })).toBeVisible();
  await manual.getByRole('button', { name: 'Fermer', exact: true }).click();
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: 'Aide : Cash remis (FCFA)', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Explication : Cash remis (FCFA)', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Explication : Cash remis (FCFA)', exact: true })).not.toBeVisible();
  await expect(form).toBeVisible();
});

test('Escape closes a keyboard-opened field explanation while keeping the debt draft', async ({ page }) => {
  await page.goto('/');
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 840 });
    if (width === 360) await page.getByRole('button', { name: 'Ouvrir le menu', exact: true }).click();
    await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Dettes & manquants', exact: true }).click();
    await page.getByRole('button', { name: 'Enregistrer une dette', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Enregistrer une dette ou une avance', exact: true });
    await form.getByLabel('Montant (FCFA)', { exact: true }).fill('107');
    await form.getByLabel('Motif', { exact: true }).fill('Brouillon à conserver');
    await form.getByRole('button', { name: 'Aide : Montant (FCFA)', exact: true }).focus();
    await page.keyboard.press('Enter');
    const help = page.getByRole('dialog', { name: 'Explication : Montant (FCFA)', exact: true });
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(help).not.toBeVisible();
    await expect(form).toBeVisible();
    await expect(form.getByLabel('Montant (FCFA)', { exact: true })).toHaveValue('107');
    await form.getByRole('button', { name: 'Fermer', exact: true }).click();
  }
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

test('an oversized personnel name stays in the form and never blocks a subsequent valid save', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Personnel', exact: true }).click();
  await page.getByRole('button', { name: 'Ajouter une serveuse', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Ajouter une serveuse', exact: true });
  const name = form.getByLabel('Nom et prénoms', { exact: true });
  await expect(name).toHaveAttribute('maxlength', '150');
  // An older client or an external input integration can bypass native limits.
  await name.evaluate(input => input.removeAttribute('maxlength'));
  await name.fill('É'.repeat(156));
  await form.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(form.getByRole('alert')).toContainText('150 caractères');
  await form.getByRole('button', { name: 'Aide : Cause du message et correction', exact: true }).click();
  const errorHelp = page.getByRole('dialog', { name: 'Explication : Cause du message et correction', exact: true });
  await expect(errorHelp).toContainText('Nom et prénoms');
  await expect(errorHelp).toContainText('Message exact');
  await expect(errorHelp).toContainText('Raccourcissez');
  await errorHelp.getByRole('button', { name: 'Fermer l’aide', exact: true }).click();
  await expect(form).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  await form.getByRole('button', { name: 'Aide : Parrain / personne de référence', exact: true }).click();
  const explanation = page.getByRole('dialog', { name: 'Explication : Parrain / personne de référence', exact: true });
  await expect(explanation).toContainText('personne de référence de la serveuse');
  await explanation.getByRole('button', { name: 'Fermer l’aide', exact: true }).click();
  const phone = form.getByLabel('Téléphone', { exact: true });
  await phone.fill('0100000107');
  await form.getByRole('button', { name: 'Aide : Téléphone', exact: true }).click();
  const phoneHelp = page.getByRole('dialog', { name: 'Explication : Téléphone', exact: true });
  await expect(phoneHelp).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(phoneHelp).not.toBeVisible();
  await expect(form).toBeVisible();
  await expect(phone).toHaveValue('0100000107');
  await name.fill('Élodie après correction');
  await form.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(form).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'Élodie après correction', exact: true })).toBeVisible();
});
