import type { Data, Employee, Product, Sheet } from '../types';
import { shiftDate, today, uid } from './format';
import { applyCommand,shortageValue } from './domain';

export function emptyData(): Data {
  return { calculationVersion: 3, employees: [], products: [], sheets: [], debts: [], settlements: [], movements: [], payrolls: [], audit: [], closures: [], managerLedger: [], managerInventories: [], settings: { barName: 'Le Comptoir', location: 'Pobè, Bénin', shortageAlert: 5000, debtLimit: 50000, advanceLimit: 15000, deductionCap: 50, creditAllowed: true } };
}
export function createDemoData(): Data {
  const data = emptyData(); const date = today();
  const names = ['Aminata Bello', 'Grâce Adjovi', 'Priscille Dossou', 'Estelle Agossou', 'Mariam Sanni', 'Chantal Hounkpe', 'Rose Akakpo', 'Nadège Ahouansou'];
  const colors = ['#d8e8de', '#f0dfd6', '#e7e2f3', '#f3e7cb', '#dbe7f0', '#f1dce4', '#dfebd4', '#e6e0d6'];
   data.employees = names.map((name, i): Employee => ({ id: uid(), name, phone: `+229 01 97 00 12 ${30 + i}`, sponsor: ['Mme Adjovi', 'M. Dossou', 'Mme Bello'][i % 3], hiredOn: shiftDate(date, -90 - i * 12), salary: i < 2 ? 35000 : 30000, status: 'active', color: colors[i], restDay: (new Date(`${date}T12:00:00Z`).getUTCDay() + 1 + i % 6) % 7 }));
  const catalog: [string, Product['category'], number, number, number, number][] = [
    ['Beaufort', 'Locale', 24, 450, 700, 186], ['Heineken', 'Importée', 24, 700, 1000, 72],
    ['Desperado canette', 'Importée', 24, 850, 1200, 18], ['Savana', 'Importée', 24, 700, 1000, 48],
    ['Voddy', 'Locale', 24, 350, 500, 96], ['Rox', 'Sans alcool', 24, 350, 500, 64],
    ['Ira', 'Locale', 12, 500, 800, 36], ['Sangria', 'Importée', 12, 900, 1500, 24],
    ['Hollandia grand', 'Importée', 24, 700, 1000, 56], ['Hollandia petit', 'Importée', 24, 400, 600, 42],
    ['Budweiser bouteille', 'Importée', 24, 700, 1000, 84], ['Budweiser canette', 'Importée', 24, 600, 900, 12],
    ['Légende', 'Locale', 24, 400, 600, 72], ['Exotic', 'Sans alcool', 24, 300, 500, 8],
    ['Blond alc', 'Locale', 24, 400, 600, 64], ['Blond sans alc', 'Sans alcool', 24, 350, 500, 52],
    ['Yaourt', 'Autre', 12, 250, 400, 30],
  ];
  data.products = catalog.map(([name, category, pack, cost, price, stock]): Product => ({ id: uid(), name, category, pack, cost, price, stock, threshold: 24 }));
  for (let days = 13; days >= 0; days--) {
    const day = shiftDate(date, -days);
    for (let i = 0; i < 6; i++) {
      const factor = days === 0 ? [1.35, 1.2, 1.05, 0.95, 0.85, 0.7][i] : 0.65 + ((days * 7 + i * 3) % 9) / 12;
      const lines = [0, 1, 2, 3, 4].map((idx, j) => { const p = data.products[idx]; const sold = Math.round(([28, 18, 10, 12, 16][j] + i % 3) * factor); return { productId: p.id, received: sold, sold, price: p.price, cost: p.cost }; });
      const total = lines.reduce((sum, l) => sum + l.sold * l.price, 0);
      const shortage = days === 0 ? [0, 1500, 0, 2000, 0, 1000][i] : (i + days) % 7 === 0 ? 1000 : 0;
      const credit = days === 0 && i === 2 ? 3000 : 0;
      const expense = days === 0 && i === 0 ? 1500 : 0;
      const momo = Math.floor(total * (0.22 + i * 0.025) / 500) * 500;
      const s: Sheet = { id: uid(), date: day, employeeId: data.employees[i].id, lines, cash: total - momo - shortage - credit - expense, momo, expense, expenseNote: expense ? 'Transport des casiers' : '', deposit: 0, credit, client: credit ? 'M. Koffi — 97 00 00 12' : '', shortage, note: '', status: 'validated', createdAt: `${day}T${14 + i}:15:00.000Z` };
      data.sheets.push(s);
      if (days <= 3 && shortageValue(s)) data.debts.push({ id: uid(), employeeId: s.employeeId, date: day, kind: 'shortage', amount: shortage, balance: shortage, sheetId: s.id, note: 'Écart constaté à la remise de caisse' });
      if (credit) data.debts.push({ id: uid(), employeeId: s.employeeId, date: day, kind: 'credit', amount: credit, balance: credit, sheetId: s.id, note: s.client });
    }
  }
  data.debts.push({ id: uid(), employeeId: data.employees[3].id, date: shiftDate(date, -5), kind: 'advance', amount: 10000, balance: 10000, note: 'Avance pour frais de scolarité' });
  const settledId = uid();
  data.debts.push({ id: settledId, employeeId: data.employees[0].id, date: shiftDate(date, -2), kind: 'credit', amount: 5000, balance: 0, note: 'M. Pascal — crédit régularisé' });
  data.settlements.push({ id: uid(), debtId: settledId, amount: 5000, date, method: 'momo', note: 'Règlement du client' });
  data.movements = data.products.map(p => ({ id: uid(), date: shiftDate(date, -14), productId: p.id, quantity: p.stock, type: 'supply', note: 'Stock de démonstration' }));
  data.managerLedger.push({ id: uid(), managerId: 'demo-manager', date: shiftDate(date,-14), kind: 'entrust', merchandiseDelta: 10000000, sobebraDelta: 5000000, otherDelta: 5000000, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Valeur confiée de démonstration' });
  for (const s of data.sheets) {
    const value = s.lines.reduce((sum,l)=>sum+l.received*l.price,0);
    const imported = s.lines.filter(l=>data.products.find(p=>p.id===l.productId)?.category==='Importée').reduce((sum,l)=>sum+l.sold*l.price,0);
    s.mode='products';s.importedValue=imported;s.managerId='demo-manager';s.shortageBasis='sold';
    s.clientCredits=s.credit?[{client:s.client,contact:'',amount:s.credit}]:[];
    for(const l of s.lines)Object.assign(l,{amount:l.sold*l.price,casesSold:0});
    data.managerLedger.push({id:uid(),managerId:'demo-manager',date:s.date,kind:'sales',merchandiseDelta:-value,cashDelta:s.cash,momoDelta:s.momo,employeeDebt:s.shortage+s.credit,note:'Fiche de démonstration',sheetId:s.id});
  }
  data.audit = [
    { id: uid(), date: `${date}T18:15:00Z`, actor: 'Robert Adé', action: 'sheet.create', detail: 'Chantal Hounkpe · fiche journalière validée' },
    { id: uid(), date: `${date}T17:35:00Z`, actor: 'Robert Adé', action: 'debt.settle', detail: 'Aminata Bello · 5 000 FCFA remboursés' },
    { id: uid(), date: `${date}T16:20:00Z`, actor: 'Robert Adé', action: 'stock.supply', detail: 'Beaufort · réception de 4 casiers' },
  ];
  let modern=upgradeDemoData(data);
  // Seeded history predates correction activation; enable its journal below.
  delete modern.correctionVersion;
  modern.products.find(p=>p.name==='Voddy')!.price=1000;
  modern.products.find(p=>p.name==='Voddy')!.stock=100;
  modern.managerLedger.push({id:uid(),managerId:'demo-admin',date:shiftDate(date,-14),kind:'entrust',merchandiseDelta:10000000,sobebraDelta:5000000,otherDelta:5000000,cashDelta:0,momoDelta:0,employeeDebt:0,note:'Valeur confiée au compte administrateur de démonstration'});
  modern.settings.paymentDelayDays=5;
  modern.dailyControlVersion=1;modern.attendanceStartsOn=date;modern.attendance??=[];
  for(const employee of modern.employees)employee.attendanceFrom=date;
  for(const entry of modern.managerLedger){if(entry.kind==='entrust'&&!entry.lines?.length){entry.sobebraDelta=Math.floor(entry.merchandiseDelta/2);entry.otherDelta=entry.merchandiseDelta-entry.sobebraDelta;}if(entry.kind==='sales'&&entry.sheetId){const sheet=modern.sheets.find(s=>s.id===entry.sheetId);if(sheet){entry.sobebraDelta=-(sheet.lines.filter(l=>modern.products.find(p=>p.id===l.productId)?.family==='sobebra').reduce((n,l)=>n+(l.amount||0),0));entry.otherDelta=entry.merchandiseDelta-entry.sobebraDelta;}}}
  // Physical movements reconcile the demo sales and the stock shown today.
  modern.movements=[];modern.inventoryBaselines=[];
  for(const p of modern.products){const sold=modern.sheets.flatMap(s=>s.lines).filter(l=>l.productId===p.id).reduce((s,l)=>s+l.sold,0);const at=`${shiftDate(date,-15)}T00:00:00.000Z`;modern.inventoryBaselines.push({productId:p.id,quantity:p.stock+sold,at});modern.movements.push({id:uid(),date:shiftDate(date,-15),productId:p.id,quantity:p.stock+sold,type:'supply',note:'Stock initial de démonstration',recordedAt:at});}
  for(const s of modern.sheets)for(const l of s.lines)modern.movements.push({id:uid(),date:s.date,productId:l.productId,quantity:-l.sold,type:'issue',note:'Vente de démonstration',sheetId:s.id,recordedAt:s.createdAt});
  const admin={id:'demo-admin',name:'Eudes Johnson',role:'admin' as const};const employee=modern.employees[2];
  const monthAgo=(n:number)=>{const d=new Date(`${date.slice(0,7)}-01T12:00:00Z`);d.setUTCMonth(d.getUTCMonth()-n);return d.toISOString().slice(0,7);};
  for(const n of [3,2,1]){const month=monthAgo(n),periodId=uid();
    if(n===2){const fine=uid();modern=applyCommand(modern,{type:'punishment.propose',payload:{id:fine,employeeId:employee.id,date:`${month}-10`,month,kind:'fine',amount:2000,reason:'Retards répétés au service'}},admin);modern=applyCommand(modern,{type:'punishment.validate',payload:{id:fine}},admin);modern=applyCommand(modern,{type:'debt.create',payload:{id:uid(),employeeId:employee.id,date:`${month}-12`,kind:'shortage',amount:5000,balance:5000,note:'Écart de caisse constaté et signé'}},admin);}
    modern=applyCommand(modern,{type:'payroll.open',payload:{id:periodId,employeeId:employee.id,month}},admin);modern=applyCommand(modern,{type:'payroll.close',payload:{id:periodId,bonus:0}},admin);
    const period=modern.payPeriods!.find(p=>p.id===periodId)!;
    if(n>1)modern=applyCommand(modern,{type:'payroll.payment',payload:{id:uid(),periodId,amount:period.net,date:period.scheduledOn,method:'cash'}},admin);
  }
  const warning=uid();modern=applyCommand(modern,{type:'punishment.propose',payload:{id:warning,employeeId:modern.employees[1].id,date,month:date.slice(0,7),kind:'warning',amount:0,reason:'Rappel des horaires de prise de service'}},admin);
  modern.dailyReceiptVersion=1;modern.dailyReceiptStartsOn=date;modern.dailyManagerPoints=[];
  for (const e of modern.employees) if (modern.sheets.some(s=>s.employeeId===e.id&&s.date===date&&s.status==='validated')&&!modern.attendance!.some(a=>a.date===date&&a.employeeId===e.id)) modern.attendance!.push({id:uid(),employeeId:e.id,date,status:'worked',author:'demo-manager',createdAt:new Date().toISOString()});
  modern.correctionVersion = 1; modern.operations = [];
  modern.reserveVersion = 1;
  modern.lossVersion = 1;
  modern.inventoryCycleVersion = 1;
  modern.consignmentVersion = 1;
  modern.approvalVersion = 1;
  modern.consignments = [];
  for (const product of modern.products) product.reserveStock = product.stock;
  return modern;
}
export function upgradeDemoData(source:Data):Data {
  source = { ...source, correctionVersion: 1, operations: source.operations || [] };
  source=structuredClone(source);source.dailyReceiptVersion=1;source.dailyReceiptStartsOn||=today();source.dailyManagerPoints||=[];source.attendance||=[];
  source.lossVersion = 1;
  source.inventoryCycleVersion = 1;
  source.consignmentVersion = 1;
  source.approvalVersion = 1;
  source.consignments ||= [];
  if (source.featureVersion===4 && source.reserveVersion!==1) {
    source.reserveVersion=1;
    for (const product of source.products) product.reserveStock=null;
  }
  for(const sheet of source.sheets)if(sheet.date===today()&&sheet.status==='validated'&&!source.attendance.some(a=>a.date===sheet.date&&a.employeeId===sheet.employeeId))source.attendance.push({id:uid(),employeeId:sheet.employeeId,date:sheet.date,status:'worked',author:sheet.managerId||'demo-manager',createdAt:sheet.createdAt});
  if(source.featureVersion===4){const upgraded={...source,dailyProductReportVersion:1,pricingVersion:1,connectedManagerVersion:1,dailyCollectionVersion:1,dailyControlVersion:1,attendanceStartsOn:source.attendanceStartsOn||today(),attendance:source.attendance||[],employees:source.employees.map(e=>({...e,attendanceFrom:e.attendanceFrom||today()}))};for(const entry of upgraded.managerLedger){if(entry.kind==='entrust'&&!entry.lines?.length){entry.sobebraDelta??=Math.floor(entry.merchandiseDelta/2);entry.otherDelta??=entry.merchandiseDelta-entry.sobebraDelta;}if(entry.kind==='sales'&&entry.sheetId&&entry.sobebraDelta===undefined){const sheet=upgraded.sheets.find(s=>s.id===entry.sheetId);if(sheet){entry.sobebraDelta=-(sheet.lines.filter(l=>upgraded.products.find(p=>p.id===l.productId)?.family==='sobebra').reduce((n,l)=>n+(l.amount||0),0));entry.otherDelta=entry.merchandiseDelta-entry.sobebraDelta;}}}return upgraded;}
  const data=structuredClone(source);data.featureVersion=4;data.dailyProductReportVersion=1;data.pricingVersion=1;data.connectedManagerVersion=1;data.dailyCollectionVersion=1;data.dailyControlVersion=1;data.attendanceStartsOn=today();data.attendance??=[];for(const employee of data.employees)employee.attendanceFrom=today();data.settings.paymentDelayDays??=5;
  data.stockReceipts??=[];data.inventories??=[];data.inventoryBaselines??=[];data.punishments??=[];data.absences??=[];data.payPeriods??=[];data.salaryPayments??=[];data.payCorrections??=[];data.payAdjustments??=[];data.payslips??=[];
  for(const p of data.products){const packed=/beaufort|heineken|desperado|savana|budweiser|légende|blond/i.test(p.name);const factor=p.stockUnit==='case'?(p.pack>1?p.pack:packed?24:1):1;
    p.family=packed?'sobebra':'other';p.casePrice=packed?(p.stockUnit==='case'?p.price:p.price*(p.pack>1?p.pack:24)):undefined;
    p.stock*=factor;p.threshold*=factor;p.cost=Math.round(p.cost/factor);p.price=Math.max(1,Math.round(p.price/factor));p.pack=packed?(p.pack>1?p.pack:24):1;p.stockUnit='bottle';
    data.inventoryBaselines.push({productId:p.id,quantity:p.stock,at:new Date().toISOString()});
  }
  // Retain every historical sheet. Amount-only history is never assigned invented quantities.
  return data;
}
