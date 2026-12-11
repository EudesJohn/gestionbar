import { expect, test } from '@playwright/test';

test('an operation can be modified and deleted with an audit trail and linked totals updated',async({page})=>{
  await page.goto('/');
  await page.getByRole('navigation').getByRole('button',{name:'Dettes & manquants',exact:true}).click();
  await page.getByRole('button',{name:'Enregistrer une dette',exact:true}).click();
  const create=page.getByRole('dialog',{name:'Enregistrer une dette ou une avance',exact:true});
  await create.getByLabel('Serveuse',{exact:true}).selectOption({index:1});
  await create.getByLabel('Montant (FCFA)',{exact:true}).fill('500');
  await create.getByLabel('Motif',{exact:true}).fill('Avance corrigeable test');
  await create.getByRole('button',{name:'Enregistrer',exact:true}).click();await expect(create).not.toBeVisible();
  await page.getByRole('navigation').getByRole('button',{name:'Corrections · 5 h',exact:true}).click();
  const row=page.getByRole('row').filter({hasText:'Avance corrigeable test'});
  await row.getByRole('button',{name:'Modifier',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Modifier cette opération',exact:true});
  await editor.getByLabel('Montant (FCFA)',{exact:true}).fill('800');
  await editor.getByLabel('Motif de la correction',{exact:true}).fill('Montant vérifié sur le reçu');
  await editor.getByRole('button',{name:'Enregistrer la modification',exact:true}).click();await expect(editor).not.toBeVisible();
  await expect(row).toContainText('1 correction(s)');
  await row.getByRole('button',{name:'Supprimer',exact:true}).click();
  const remove=page.getByRole('dialog',{name:'Supprimer cette opération',exact:true});
  await remove.getByLabel('Motif de la correction',{exact:true}).fill('Saisie faite en double');
  await remove.getByRole('button',{name:'Confirmer la suppression',exact:true}).click();await expect(remove).not.toBeVisible();
  await expect(row).toContainText('Supprimée');await expect(row).toContainText('2 correction(s)');
  await page.getByRole('navigation').getByRole('button',{name:'Dettes & manquants',exact:true}).click();
  await expect(page.getByRole('row').filter({hasText:'Avance corrigeable test'})).toHaveCount(0);
});

test('a locked action explains the five-hour deadline on a phone and never resets it',async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.goto('/');
  await expect(page.getByRole('heading',{name:'Bonjour, Eudes'})).toBeVisible();
  await page.evaluate(async()=>{
    const storage=await import('/src/lib/private-storage.ts' as string);const snapshot=await storage.readSnapshot('demo');
    snapshot.data.correctionVersion=1;
    snapshot.data.operations=[{id:'expired',author:snapshot.profile.id,createdAt:new Date(Date.now()-5*60*60*1000).toISOString(),version:1,deleted:false,revisions:[],command:{type:'debt.create',payload:{id:'expired-debt',employeeId:snapshot.data.employees[0].id,date:'2026-01-10',kind:'advance',amount:1000,note:'Délai expiré test'}}}];
    await storage.saveSnapshot('demo',snapshot);
  });await page.reload();
  await page.getByRole('button',{name:'Ouvrir le menu',exact:true}).click();
  await page.getByRole('navigation').getByRole('button',{name:'Corrections · 5 h',exact:true}).click();
  const row=page.getByRole('row').filter({hasText:'Délai expiré test'});await expect(row).toContainText('Verrouillée');
  const button=row.getByRole('button',{name:'Modifier',exact:true});await expect(button).toHaveAttribute('aria-disabled','true');
  await button.scrollIntoViewIfNeeded();await button.press('Enter');
  const feedback=page.getByRole('dialog',{name:'Avant de continuer',exact:true});await expect(feedback).toContainText('Délai de 5 heures dépassé');
  await expect(feedback).toContainText('administrateur');
  expect(await feedback.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
});
