import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('calendar periods and manager/server filters drive the complete spreadsheet and PDF totals', async ({ page }) => {
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/'); await page.getByRole('navigation').getByRole('button', { name: 'Rapports', exact: true }).click();
  const period = page.getByRole('group', { name: 'Période du rapport', exact: true });
  await expect(period.getByRole('button', { name: 'Journalier', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Gérant du rapport', { exact: true }).selectOption('demo-manager');
  await page.getByLabel('Serveuse du rapport', { exact: true }).selectOption({ label: 'Aminata Bello' });
  for (const label of ['Journalier', 'Hebdomadaire', 'Mensuel']) {
    await period.getByRole('button', { name: label, exact: true }).click();
    const [excel] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel', exact: true }).click()]);
    const {default:ExcelJS}=await import('exceljs');const book=new ExcelJS.Workbook();await book.xlsx.readFile((await excel.path())!);
    const managers = book.worksheets.find(w=>w.name.includes('Totaux par gérant'))!, servers = book.worksheets.find(w=>w.name.includes('Totaux par serveuse'))!;
    expect(managers.getRow(2).getCell(1).value).toBe('Robert Gérant');expect(managers.rowCount).toBe(3);
    expect(servers.getRow(2).getCell(1).value).toBe('Aminata Bello');expect(servers.rowCount).toBe(3);
    expect(managers.getRow(2).getCell(7).value).toBe(Number(managers.getRow(2).getCell(5).value)+Number(managers.getRow(2).getCell(6).value));
    expect(managers.getRow(3).getCell(7).value).toBe(managers.getRow(2).getCell(7).value);
    expect(book.worksheets.some(w=>w.name.includes('Journal de toutes'))).toBe(true);
    const [pdf]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Rapport PDF',exact:true}).click()]);
    const bytes=await readFile((await pdf.path())!);expect(bytes.subarray(0,4).toString()).toBe('%PDF');expect(bytes.toString('latin1')).toContain('Totaux par serveuse');expect(bytes.length).toBeGreaterThan(10000);
  }
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
