import { readFile,writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const source=await readFile(new URL('../docs/GUIDE_V4.md',import.meta.url),'utf8');
const escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const inline=value=>escape(value).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/`([^`]+)`/g,'<code>$1</code>');
let content='',list=false;
for(const line of source.split(/\r?\n/)){
 if(line.startsWith('- ')){if(!list){content+='<ul>';list=true;}content+=`<li>${inline(line.slice(2))}</li>`;continue;}
 if(list){content+='</ul>';list=false;}
 if(!line.trim())continue;
 if(line.startsWith('# ')){content+=`<h1>${inline(line.slice(2))}</h1>`;continue;}
 if(line.startsWith('## ')){content+=`<h2>${inline(line.slice(3))}</h2>`;continue;}
 content+=`<p>${inline(line)}</p>`;
}
if(list)content+='</ul>';
const html=`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Comptoir — Guide produits et paie</title><style>
@page{size:A4;margin:17mm}body{font:11pt/1.55 Arial,sans-serif;color:#20352d;max-width:850px;margin:32px auto;padding:0 20px}h1,h2,strong{color:#143d32}h1{font-size:25pt}h2{font-size:15pt;margin-top:25px;break-after:avoid}li,p{margin:9px 0}code{font-size:10pt}a{color:#143d32}@media print{body{margin:0;padding:0;max-width:none}h2{break-after:avoid}li{break-inside:avoid}}
</style></head><body>${content}</body></html>`;
await writeFile(new URL('../public/guide-v4.html',import.meta.url),html,'utf8');
const browser=await chromium.launch();
try{const page=await browser.newPage();await page.setContent(html,{waitUntil:'load'});await page.pdf({path:fileURLToPath(new URL('../public/guide-v4.pdf',import.meta.url)),format:'A4',printBackground:true});}finally{await browser.close();}
console.log('Guide généré : public/guide-v4.html et public/guide-v4.pdf');
