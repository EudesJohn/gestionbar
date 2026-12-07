import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const source = await readFile('docs/GUIDE_ADMINISTRATEUR.md', 'utf8');
const manifest = JSON.parse(await readFile('docs/guide-admin/assets/manifest.json', 'utf8'));
const escape = value => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
const inline = value => escape(value)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
const lines = source.split(/\r?\n/);
let html = '';
let list = false;
let table = false;
const closeList = () => { if (list) { html += '</ul>'; list = false; } };
const closeTable = () => { if (table) { html += '</tbody></table>'; table = false; } };
for (const line of lines) {
  if (!line.trim()) { closeList(); closeTable(); continue; }
  if (line.startsWith('# ')) { closeList(); closeTable(); html += `<h1>${inline(line.slice(2))}</h1>`; continue; }
  if (line.startsWith('## ')) { closeList(); closeTable(); html += `<h2>${inline(line.slice(3))}</h2>`; continue; }
  if (line.startsWith('### ')) { closeList(); closeTable(); html += `<h3>${inline(line.slice(4))}</h3>`; continue; }
  if (line.startsWith('> ')) { closeList(); closeTable(); html += `<blockquote>${inline(line.slice(2))}</blockquote>`; continue; }
  if (line.startsWith('- ')) { closeTable(); if (!list) { html += '<ul>'; list = true; } html += `<li>${inline(line.slice(2))}</li>`; continue; }
  if (line.startsWith('|')) {
    closeList();
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    if (cells.every(cell => /^[-: ]+$/.test(cell))) continue;
    if (!table) { html += '<table><thead><tr>' + cells.map(cell => `<th>${inline(cell)}</th>`).join('') + '</tr></thead><tbody>'; table = true; }
    else html += '<tr>' + cells.map(cell => `<td>${inline(cell)}</td>`).join('') + '</tr>';
    continue;
  }
  closeList(); closeTable();
  if (line.startsWith('```')) { html += '<pre>'; continue; }
  html += `<p>${inline(line)}</p>`;
}
closeList(); closeTable();

const imageNotes = new Map(manifest.screenshots.map(item => [item.name, item.note]));
const preferred = ['connexion', 'navigation', 'tableau-bord-haut', 'fiche-jour', 'nouvelle-fiche', 'fiche-credit', 'detail-fiche', 'catalogue', 'stock', 'compte-gerant', 'journal-gerant', 'confier-casiers', 'depot-promoteur', 'inventaire-gerant', 'dettes', 'salaires', 'rapports', 'repartition-ventes', 'recettes-depenses', 'graphe-dettes', 'graphe-stock', 'parametres', 'comptes', 'mon-compte', 'audit', 'hors-connexion', 'menu-mobile', 'tableau-mobile'];
const existing = new Set(manifest.screenshots.map(item => item.name));
const figureNames = preferred.filter(name => existing.has(name));
const figures = (await Promise.all(figureNames.map(async name => {
  const image = (await readFile(`docs/guide-admin/assets/${name}.png`)).toString('base64');
  return `<figure><img src="data:image/png;base64,${image}" alt="Capture fictive : ${escape(imageNotes.get(name) || name)}"><figcaption>${escape(imageNotes.get(name) || name)}.</figcaption></figure>`;
}))).join('');
const documentHTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>
@page { size: A4; margin: 16mm 15mm 17mm; }
* { box-sizing: border-box; }
body { font-family: Arial, sans-serif; color: #20352d; font-size: 10.5pt; line-height: 1.45; margin: 0; }
h1 { font-size: 28pt; color: #143d32; margin: 0 0 10pt; line-height: 1.08; }
h2 { font-size: 17pt; color: #143d32; border-bottom: 1px solid #d8e4dc; padding-bottom: 5pt; margin: 19pt 0 8pt; page-break-after: avoid; }
h3 { font-size: 12.5pt; color: #267052; margin: 13pt 0 5pt; page-break-after: avoid; }
p { margin: 0 0 7pt; }
ul { margin: 3pt 0 8pt 17pt; padding: 0; }
li { margin: 2pt 0; }
strong { color: #143d32; }
code { background: #edf3ee; padding: 1pt 3pt; border-radius: 3pt; font-family: Consolas, monospace; font-size: 9pt; }
blockquote { margin: 8pt 0 12pt; padding: 8pt 10pt; border-left: 4pt solid #b48739; background: #fbf7ed; }
table { width: 100%; border-collapse: collapse; margin: 7pt 0 10pt; font-size: 9pt; page-break-inside: avoid; }
th { background: #143d32; color: white; text-align: left; padding: 5pt; }
td { border-bottom: 1px solid #dce6df; padding: 5pt; vertical-align: top; }
figure { margin: 13pt 0 16pt; page-break-inside: avoid; }
figure img { display: block; width: 100%; max-height: 175mm; object-fit: contain; object-position: top; border: 1px solid #d8e4dc; }
figcaption { color: #63736d; font-size: 8.5pt; margin-top: 4pt; }
.cover { min-height: 245mm; display: flex; flex-direction: column; justify-content: space-between; page-break-after: always; }
.cover .mark { color: #b48739; font-size: 13pt; letter-spacing: 2pt; font-weight: bold; }
.cover h1 { font-size: 38pt; margin-top: 45mm; }
.cover .subtitle { font-size: 16pt; color: #63736d; max-width: 125mm; }
.cover .meta { border-top: 1px solid #d8e4dc; padding-top: 9pt; color: #63736d; }
.toc { page-break-after: always; }
.toc h2 { margin-top: 0; }
.toc li { margin: 5pt 0; }
.gallery { page-break-before: always; }
.footer { position: fixed; bottom: -10mm; left: 0; right: 0; color: #849a8c; font-size: 8pt; text-align: center; }
</style></head><body>
<div class="footer">Comptoir — Guide administrateur · Données des captures entièrement fictives</div>
<section class="cover"><div><div class="mark">COMPTOIR · LA GESTION, AU CLAIR.</div><h1>Guide administrateur</h1><p class="subtitle">Configurer le bar, valoriser les casiers, suivre le compte du gérant et contrôler les fiches journalières en montants.</p></div><div class="meta">Version saisie globale en montants · FCFA · Document en français<br>Les captures sont produites localement avec des comptes et données fictifs.</div></section>
<section class="toc"><h2>Sommaire opérationnel</h2><ol><li>Objectif, rôles et première configuration</li><li>Personnel et catalogue par casier/carton</li><li>Réserve centrale et compte du gérant</li><li>Fiche journalière, crédits clients et manquants</li><li>Dettes, salaires et clôture</li><li>Rapports, hors connexion et sécurité</li><li>Dépannage et contrôle mensuel</li></ol><blockquote><strong>Formule de référence :</strong> 100 000 − 80 000 cash − 15 000 Momo = 5 000 FCFA de manquant, imputé une seule fois à la serveuse.</blockquote></section>
<article>${html}</article>
<section class="gallery"><h2>Parcours illustré</h2><p>Les images suivantes montrent les composants réels de l'application avec une base de démonstration isolée. Elles ne contiennent ni identifiant de production ni secret.</p>${figures}</section>
</body></html>`;
await mkdir('public', { recursive: true });
await writeFile('public/guide-administrateur.html', documentHTML, 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1240, height: 900 } });
await page.setContent(documentHTML, { waitUntil: 'load' });
await page.pdf({ path: 'public/guide-administrateur.pdf', format: 'A4', printBackground: true, displayHeaderFooter: false, margin: { top: '16mm', right: '15mm', bottom: '17mm', left: '15mm' } });
await browser.close();
console.log(JSON.stringify({ pdf: 'public/guide-administrateur.pdf', html: 'public/guide-administrateur.html', figures: figureNames.length }));
