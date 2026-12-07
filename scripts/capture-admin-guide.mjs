import { mkdir, rm, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Screenshots of the real components with isolated fictional data.
// No production account, token, database or business record is used.
const output = 'docs/guide-admin/assets';
const baseURL = process.env.GUIDE_BASE_URL || 'http://127.0.0.1:5178';
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1360, height: 980 }, locale: 'fr-FR', deviceScaleFactor: 1, serviceWorkers: 'block' });
// Fail closed: the documentation run can reach only the local Vite server.
await context.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort());
const storeModule = `
 import React from '/node_modules/.vite/deps/react.js';
import {createDemoData} from '/src/lib/seed.ts';
import {applyCommand,payrollPreview} from '/src/lib/domain.ts';
import {today,uid,shiftDate} from '/src/lib/format.ts';
 const {createContext,useContext,useState}=React;
 const Context=createContext(null);
export function StoreProvider({children}) {
 const [data,setData]=useState(()=>{
  const d=createDemoData();d.securityVersion=1;
   d.settings.barName='Le Comptoir — exemple';
   d.managerLedger.forEach(entry=>entry.managerId='guide-manager');
   d.sheets.forEach(sheet=>sheet.managerId='guide-manager');
   d.products.forEach(product=>{product.cost*=product.pack;product.price*=product.pack;product.stock=Math.ceil(product.stock/product.pack);product.threshold=2;product.pack=1;product.stockUnit='case';});
   d.products[0].price=6000;d.products[0].cost=4000;d.products[0].stock=80;
   d.movements=d.products.map(product=>({id:uid(),date:shiftDate(today(),-14),productId:product.id,quantity:product.stock,type:'supply',note:'Inventaire fictif en casiers'}));
   d.managerLedger.push({id:'deposit-guide',managerId:'guide-manager',date:today(),kind:'deposit',merchandiseDelta:0,cashDelta:-80000,momoDelta:0,employeeDebt:0,note:'Reçu fictif de dépôt au promoteur'});
   const expected=d.managerLedger.reduce((sum,entry)=>sum+entry.merchandiseDelta,0);
   d.managerInventories.push({id:'inventory-guide',managerId:'guide-manager',date:today(),expected,actual:expected-2000,gap:-2000,note:'Écart fictif à vérifier'});
   d.sheets[d.sheets.length-1].importedValue=null;
  d.employees.forEach((e,i)=>{e.phone='+229 01 00 00 00 '+String(i+10);});
  const last=d.employees[7];last.status='departed';last.departedOn=shiftDate(today(),-1);last.departureReason='Fin de contrat — exemple';
  const previous=shiftDate(today().slice(0,7)+'-01',-1).slice(0,7);
  d.payrolls.push({id:'paid-guide',employeeId:d.employees[0].id,month:previous,base:35000,bonus:0,deductions:0,net:35000,paidOn:previous+'-28',allocations:[]});
  return d;
 });
  const mode=new URLSearchParams(location.search).get('guide')||'main';
 const admin={id:'guide-admin',name:'Alexis Promoteur',role:'admin'};
 const profiles=[admin,{id:'guide-manager',name:'Robert Gérant',role:'manager'},{id:'guide-pending',name:'Compte en attente',role:'pending'}];
 const empty=mode==='queue-empty';
 const pending=mode.startsWith('queue')&&!empty?[{id:'guide-refused',createdAt:new Date().toISOString(),command:{type:'sheet.create',payload:{employeeId:data.employees[6].id,date:today()}},error:'Une fiche existe déjà pour cette serveuse et cette date.'}]:[];
  const profile=mode==='login'?null:admin;
   const value={data,profile,profiles,loading:false,busy:false,online:mode!=='offline',demo:false,pending,error:'',
    execute:async command=>{if(command.type==='profile.role')return 'saved';setData(previous=>applyCommand(previous,command,admin));return 'saved';},
     sync:async()=>{},discard:async()=>{},signIn:async()=>{},signOut:async()=>{}};
 return React.createElement(Context.Provider,{value},children);
}
export function useStore(){return useContext(Context);}
`;
const supabaseModule = `export const supabase={auth:{getUser:async()=>({data:{user:{email:'admin@exemple.invalid'}},error:null}),getSession:async()=>({data:{session:{access_token:'guide-fictif-aucun-acces'}},error:null})}};`;
await context.route(/\/src\/store\.tsx(?:\?.*)?$/, route => route.fulfill({ contentType: 'application/javascript', body: storeModule }));
await context.route(/\/src\/lib\/supabase\.ts(?:\?.*)?$/, route => route.fulfill({ contentType: 'application/javascript', body: supabaseModule }));
await context.route('**/api/accounts', route => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'fictif', name: 'Robert Gérant', role: 'manager' }) }));
const page = await context.newPage();
const errors = []; page.on('pageerror', error => errors.push(error.message));
const shots = [];
async function save(name, locator, note) {
  await page.evaluate(() => document.fonts.ready);
  const target = locator || page.locator('main');
  await target.screenshot({ path: `${output}/${name}.png`, animations: 'disabled' });
  shots.push({ name, note });
}
async function nav(name) { await page.getByRole('navigation').getByRole('button', { name, exact: name !== 'Dettes & manquants' }).click(); }
async function close() { const dialog=page.getByRole('dialog'); await dialog.getByRole('button', { name: 'Fermer', exact: true }).first().click(); }
async function screenshotDialog(name, note) { const dialog=page.getByRole('dialog'); await dialog.waitFor(); await save(name, dialog, note); }
try {
  await page.goto(`${baseURL}/?guide=login`);
  await page.getByRole('heading').first().waitFor();
  await save('connexion',page.locator('.login-page'),'Connexion avec e-mail et mot de passe, données fictives.');
  await page.goto(`${baseURL}/?guide=main`);
  await page.getByRole('heading',{name:'Bonjour, Alexis'}).waitFor();
  await page.screenshot({path:`${output}/navigation.png`,animations:'disabled'});shots.push({name:'navigation',note:'Vue des zones de navigation.'});
  await save('tableau-bord-haut',page.locator('.stats-grid').first(),'Indicateurs du jour avec données fictives.');
  await page.getByRole('button',{name:'Rechercher…'}).click();
  await page.getByRole('dialog').getByPlaceholder('Que recherchez-vous ?').fill('Aminata');
  await screenshotDialog('recherche','Recherche globale.'); await close();
  await page.getByRole('button',{name:'Voir les notifications'}).click();await screenshotDialog('notifications','Notifications calculées dans l’application.');await close();
  await nav('Fiche du jour'); await save('fiche-jour',null,'Liste des fiches.');
  await page.getByRole('button',{name:'Nouvelle fiche',exact:true}).click();
  const d=page.getByRole('dialog');
  await d.getByLabel('Serveuse',{exact:true}).selectOption({label:'Rose Akakpo'});
  await d.getByLabel('Marchandise prise / vente totale',{exact:true}).fill('100000');
  await d.getByLabel('Cash remis',{exact:true}).fill('80000');await d.getByLabel('Mobile Money remis',{exact:true}).fill('15000');
  // Expand only the viewport for this long form so the screenshot remains legible in the manual.
  await page.setViewportSize({width:1360,height:1600});await screenshotDialog('nouvelle-fiche','100 000 de marchandise, 80 000 cash, 15 000 Momo : 5 000 de manquant.');
  await d.getByLabel('Mobile Money remis',{exact:true}).fill('10000');
  await d.getByRole('button',{name:'Ajouter un client à crédit',exact:true}).click();
  await d.getByLabel('Nom du client 1',{exact:true}).fill('Client exemple');await d.getByLabel('Contact du client 1',{exact:true}).fill('Contact fictif');await d.getByLabel('Montant dû par le client 1',{exact:true}).fill('5000');
  await screenshotDialog('fiche-credit','Client identifié : 5 000 de crédit et 5 000 de manquant.');await close();await page.setViewportSize({width:1360,height:980});
  await page.getByRole('row').filter({hasText:'Aminata Bello'}).getByRole('button').click();await screenshotDialog('detail-fiche','Détail de la fiche globale et de ses remises.');
  await page.getByRole('button',{name:'Corriger cette fiche',exact:true}).click();await screenshotDialog('correction-fiche','Annulation motivée sans validation pendant la capture.');await close();
  await page.getByRole('button',{name:'Clôturer la journée',exact:true}).click();await screenshotDialog('cloture','Synthèse de clôture, aucun enregistrement.');await close();
  await nav('Personnel');await save('personnel',null,'Personnel actif.');
  await page.getByRole('button',{name:'Ajouter une serveuse',exact:true}).click();await screenshotDialog('ajouter-serveuse','Tous les champs de création.');await close();
  await page.getByRole('button').filter({has:page.getByRole('heading',{name:'Aminata Bello',exact:true})}).click();await screenshotDialog('dossier-serveuse','Dossier individuel.');
  await page.getByRole('button',{name:'Modifier le salaire',exact:true}).click();await screenshotDialog('modifier-salaire','Salaire de base réservé à l’administrateur.');await close();
  await page.getByRole('button').filter({has:page.getByRole('heading',{name:'Aminata Bello',exact:true})}).click();await page.getByRole('button',{name:'Terminer le contrat',exact:true}).click();await screenshotDialog('sortie-contrat','Sortie motivée, non validée dans la capture.');await close();
  await page.getByRole('button',{name:'Anciens contrats',exact:true}).click();await save('anciens-contrats',null,'Historique du personnel sorti.');
  await nav('Catalogue produits');await save('catalogue',null,'Catalogue, prix, conditionnement et réserve.');
  await page.getByRole('button',{name:'Ajouter un produit',exact:true}).click();await screenshotDialog('ajouter-produit','Création et stock initial.');await close();
  await nav('Stock & inventaire');await save('stock',null,'État du stock de réserve.');
  await page.getByRole('button',{name:'Approvisionner',exact:true}).click();await screenshotDialog('approvisionnement','Quantité dans l’unité du produit.');await close();
  await page.getByRole('button',{name:'Faire un inventaire',exact:true}).click();await screenshotDialog('inventaire','Comptage réel de la réserve en casiers.');await close();
  await page.getByRole('button',{name:'Mouvements',exact:true}).click();await save('mouvements',null,'Historique des entrées, sorties et ajustements.');
  await nav('Compte du gérant');await save('compte-gerant',page.locator('.stats-grid'),'Les quatre soldes du compte.');
  await save('journal-gerant',page.locator('section.panel').first(),'Historique des opérations du compte.');
  await page.getByRole('button',{name:'Confier des casiers',exact:true}).click();
  await page.getByRole('button',{name:'Ajouter un produit à confier',exact:true}).click();await page.getByLabel('Nombre de casiers 1',{exact:true}).fill('10');await page.getByLabel('Référence / observation',{exact:true}).fill('Bon fictif de remise');
  await screenshotDialog('confier-casiers','10 casiers à 6 000 FCFA : 60 000 FCFA confiés.');await close();
  await page.getByRole('button',{name:'Enregistrer un dépôt',exact:true}).click();await page.getByLabel('Montant effectivement déposé (FCFA)',{exact:true}).fill('80000');await page.getByLabel('Référence / destinataire du dépôt',{exact:true}).fill('Reçu fictif — promoteur');await screenshotDialog('depot-promoteur','Dépôt du cash effectivement remis.');await close();
  await page.getByRole('button',{name:'Inventaire en valeur',exact:true}).click();await screenshotDialog('inventaire-gerant','Comptage du comptoir au prix de vente.');await close();
  await page.getByRole('button',{name:/Annuler Dépôt au promoteur/}).first().click();await screenshotDialog('correction-compte','Écriture inverse motivée.');await close();
  await nav('Dettes & manquants');await save('dettes',null,'Solde et filtres de dettes.');
  await page.getByRole('button',{name:'Enregistrer une dette',exact:true}).click();await screenshotDialog('nouvelle-dette','Création manuelle d’une dette ou avance.');await close();
  await page.getByRole('button',{name:'Régulariser',exact:true}).first().click();await screenshotDialog('remboursement','Remboursement partiel ou total.');await close();
  await page.getByRole('button',{name:'Soldées',exact:true}).click();await save('dettes-soldees',null,'Les dettes soldées restent consultables.');
  await nav('Salaires');await save('salaires',null,'Préparation des salaires.');
  await page.getByRole('button',{name:'Préparer le paiement',exact:true}).first().click();await screenshotDialog('paiement-salaire','Relevé avant confirmation de paiement.');await close();
  const month=page.getByLabel('Mois des salaires');const selected=await month.inputValue();
  const previous=new Date(selected+'-01T12:00:00Z');previous.setUTCDate(0);
  await month.fill(previous.toISOString().slice(0,7));await page.getByRole('button',{name:'Voir le relevé',exact:true}).first().click();await screenshotDialog('salaire-paye','Salaire enregistré et bouton PDF.');await close();
  await nav('Rapports');await save('rapports',page.locator('.analytics-lead'),'Courbe des ventes et répartition des encaissements.');
  for(const [name,title] of [['repartition-ventes','Répartition globale des ventes'],['ventes-serveuses','Ventes par serveuse'],['recettes-depenses','Recettes remises & dépenses'],['manquants-credits','Manquants & crédits clients'],['cash-momo','Cash & Momo au fil du temps'],['calendrier','Activité des jours'],['produits-historiques','Détail produit historique'],['graphe-dettes','Dettes encore dues'],['graphe-stock','Réserve & seuils de stock']]) await save(name,page.getByRole('region',{name:title,exact:true}),title);
  await page.getByRole('region',{name:'Évolution des ventes',exact:true}).getByRole('group',{name:/Courbe des ventes/}).focus();await page.keyboard.press('End');
  await save('graphe-interactif',page.getByRole('region',{name:'Évolution des ventes',exact:true}),'Lecture clavier et montants.');
  await page.getByRole('region',{name:'Évolution des ventes',exact:true}).getByText('Voir les chiffres',{exact:true}).click();await save('graphe-chiffres',page.getByRole('region',{name:'Évolution des ventes',exact:true}),'Tableau de valeurs déplié.');
  await page.getByRole('button',{name:'Paramètres',exact:true}).click();await save('parametres',null,'Paramètres de l’établissement.');
  await page.getByRole('button',{name:'Comptes & rôles',exact:true}).click();await save('comptes',null,'Rôles et suspensions fictifs.');
  await page.getByRole('button',{name:'Créer un compte',exact:true}).click();await screenshotDialog('creer-compte','Formulaire vide, aucun mot de passe illustré.');await close();
  await page.getByLabel('Rôle de Robert Gérant',{exact:true}).selectOption('pending');await screenshotDialog('changer-role','Confirmation de suspension, non validée.');await close();
  await page.getByRole('button',{name:'Mon compte',exact:true}).click();await save('mon-compte',null,'Nom, e-mail et mot de passe ; adresses fictives.');
  await page.getByRole('button',{name:'Journal d’activité',exact:true}).click();await save('audit',null,'Journal d’audit fictif.');
  await page.locator('.profile-button').click();await screenshotDialog('profil-deconnexion','Déconnexion et rôle.');await close();
  await page.getByRole('button',{name:'Aide & prise en main',exact:true}).click();await screenshotDialog('aide','Aide intégrée.');await close();
  await page.goto(`${baseURL}/?guide=queue`);
  await page.getByRole('button',{name:'Vérifier',exact:true}).click();await screenshotDialog('file-attente','Conflit de synchronisation fictif.');await close();
  await page.goto(`${baseURL}/?guide=offline`);await save('hors-connexion',page.locator('.status-banner'),'Indication hors connexion illustrée.');
  await page.setViewportSize({width:390,height:844});await page.goto(`${baseURL}/?guide=main`);
  await page.getByRole('button',{name:'Ouvrir le menu',exact:true}).click();await save('menu-mobile',page.locator('body'),'Menu latéral sur téléphone.');
  await page.getByRole('navigation').getByRole('button',{name:'Tableau de bord',exact:true}).click();await page.screenshot({path:`${output}/tableau-mobile.png`,animations:'disabled'});shots.push({name:'tableau-mobile',note:'Tableau de bord sur téléphone.'});
  if(errors.length) throw new Error(errors.join('\n'));
  await writeFile(`${output}/manifest.json`,JSON.stringify({date:new Date().toISOString(),source:'Composants réels, données entièrement fictives et environnement local isolé',screenshots:shots},null,2));
  console.log(JSON.stringify({screenshots:shots.length,productionWrites:0,realCredentials:0,errors}));
} catch (error) {
  console.error(JSON.stringify({ browserErrors: errors, failure: error.message }));
  await page.screenshot({ path: `${output}/capture-error.png` });
  throw error;
} finally { await browser.close(); }
