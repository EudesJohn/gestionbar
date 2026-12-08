import {expect,test} from '@playwright/test';
import {readFile} from 'node:fs/promises';

test('records 242 bottles from cases and loose bottles and values Voddy directly',async({page})=>{
 await page.goto('/');await page.getByRole('navigation').getByRole('button',{name:'Stock & inventaire',exact:true}).click();
 await expect(page.getByRole('row').filter({hasText:'Voddy'})).toContainText('100 000 FCFA');
 await page.getByRole('button',{name:'Faire un inventaire',exact:true}).click();const dialog=page.getByRole('dialog');
 await dialog.getByLabel('Nature du comptage', { exact: true }).selectOption('initial');await dialog.getByLabel('Beaufort',{exact:true}).check();
 await dialog.getByLabel('Comptage Beaufort — casiers',{exact:true}).fill('10');await dialog.getByLabel('Comptage Beaufort — bouteilles',{exact:true}).fill('2');
 await expect(dialog).toContainText('242 bouteilles au total');await dialog.getByLabel('Motif / observation',{exact:true}).fill('Stock existant à l’ouverture');await dialog.getByRole('button', { name: 'Valider le stock', exact: true }).click();
 await expect(dialog).not.toBeVisible();await expect(page.getByRole('row').filter({hasText:'Beaufort'})).toContainText('10 casiers 2 bouteilles');
 await page.reload();await page.getByRole('navigation').getByRole('button',{name:'Stock & inventaire',exact:true}).click();await expect(page.getByRole('row').filter({hasText:'Beaufort'})).toContainText('10 casiers 2 bouteilles');
 await page.getByRole('button',{name:'Inventaires',exact:true}).click();
 await page.getByRole('textbox',{name:'Rechercher…',exact:true}).fill('sans-correspondance-inventaire');
 await expect(page.locator('.inventory-block')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Corriger par annulation',exact:true})).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'Aucun inventaire trouvé',exact:true})).toBeVisible();
 await page.getByRole('textbox',{name:'Rechercher…',exact:true}).fill('Beaufort');
 await expect(page.locator('.inventory-block')).toHaveCount(1);
 await expect(page.getByRole('row').filter({hasText:'Beaufort'})).toContainText('242');
});
test('proposes, validates and cancels a fine while keeping the cancellation visible',async({page})=>{
 await page.goto('/');await page.getByRole('navigation').getByRole('button',{name:'Punitions',exact:true}).click();await page.getByRole('button', { name: 'Proposer une punition', exact: true }).click();const dialog=page.getByRole('dialog');
 await dialog.getByLabel('Type',{exact:true}).selectOption('fine');await dialog.getByLabel('Amende (FCFA)', { exact: true }).fill('2000');await dialog.getByLabel('Motif',{exact:true}).fill('Retard répété au service');await dialog.getByRole('button', { name: 'Enregistrer la proposition', exact: true }).click();await expect(dialog).not.toBeVisible();
 const row=page.getByRole('row').filter({hasText:'Retard répété au service'});await row.getByRole('button',{name:'Valider',exact:true}).click();await expect(row).toContainText('Validée');await row.getByRole('button',{name:'Annuler',exact:true}).click();await page.getByLabel('Motif d’annulation',{exact:true}).fill('Justificatif accepté après vérification');await page.getByRole('button', { name: 'Confirmer l’annulation', exact: true }).click();await expect(row).toContainText('Annulée');await expect(row).toContainText('Justificatif accepté après vérification');
});
test('A4 payslip contains paid history and open debts and downloads a PDF',async({page})=>{
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  // An observation already queued by the browser can arrive during unmount.
  await page.addInitScript(() => {
    const NativeObserver = ResizeObserver;
    window.ResizeObserver = class extends NativeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        this.flush = () => callback([], this);
      }
      private flush: () => void;
      disconnect() { super.disconnect(); queueMicrotask(this.flush); }
    };
  });
 await page.goto('/');await page.getByRole('navigation').getByRole('button',{name:'Salaires',exact:true}).click();
 const previous=new Date();previous.setUTCDate(1);previous.setUTCMonth(previous.getUTCMonth()-1);await page.getByLabel('Mois des salaires', { exact: true }).fill(previous.toISOString().slice(0,7));
 await page.getByRole('row').filter({hasText:'Priscille Dossou'}).getByRole('button', { name: 'Ouvrir la période', exact: true }).click();const doc=page.locator('.payslip-print');await expect(doc).toBeVisible();await expect(doc).toContainText('Périodes déjà payées');await expect(doc).toContainText('Dettes encore ouvertes');await expect(doc).toContainText('Signature de la serveuse');
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'PDF A4',exact:true}).click()]);expect(download.suggestedFilename()).toMatch(/\.pdf$/);
 await page.emulateMedia({media:'print'});
 await expect(doc).toBeVisible();await expect(page.locator('.topbar')).not.toBeVisible();await expect(page.getByRole('heading',{name:'Salaires',exact:true})).not.toBeVisible();
  const printed=await page.pdf({format:'A4',path:'test-results/bulletin-navigateur.pdf'});expect(printed.length).toBeGreaterThan(10000);
  expect(errors).toEqual([]);
});
test('family-filtered product exports contain integer quantities, sales and gains',async({page})=>{
 await page.goto('/');const panel=page.locator('.product-statistics');await panel.getByLabel('Famille de produits', { exact: true }).selectOption('other');
 const table=panel.locator('table').first();await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table).toContainText('Voddy');await expect(table).not.toContainText('Beaufort');
  const [excel]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Excel produits',exact:true}).click()]);const {default:ExcelJS}=await import('exceljs');const book=new ExcelJS.Workbook();await book.xlsx.readFile((await excel.path())!);const row=book.getWorksheet('Totaux par produit')!.getRow(2);expect(row.getCell(1).value).toBe('Voddy');for(const cell of [3,4,5,6,7])expect(Number.isSafeInteger(row.getCell(cell).value)).toBe(true);expect(Number(row.getCell(3).value)).toBeGreaterThan(0);
 const [pdf]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'PDF produits',exact:true}).click()]);const bytes=await readFile((await pdf.path())!);expect(bytes.subarray(0,4).toString()).toBe('%PDF');expect(bytes.length).toBeGreaterThan(1000);
});
