import { describe,expect,it } from 'vitest';
import { applyCommand } from '../src/lib/domain';
import { emptyData,createDemoData } from '../src/lib/seed';
import { bottles,quantityLabel,calculatePeriod,newPayPeriod,paidAmount,periodState,pricedAmount,stockValue,custodyValue } from '../src/lib/business';
import { remainingValue } from '../src/lib/domain';
import { projectPending } from '../src/lib/offline';
import { today,uid } from '../src/lib/format';
import type { Data,Profile,QueuedCommand } from '../src/types';
const admin:Profile={id:'admin',name:'Admin',role:'admin'};const manager:Profile={id:'manager',name:'Gérant',role:'manager'};
function fixture():Data{const d=emptyData();d.featureVersion=4;d.settings.paymentDelayDays=5;d.employees.push({id:'e',name:'Grâce Adjovi',phone:'',sponsor:'',hiredOn:'2026-01-01',salary:30000,status:'active',restDay:(new Date(`${today()}T12:00:00Z`).getUTCDay()+1)%7,color:'#ddd'});d.products.push({id:'p',name:'Beaufort',family:'sobebra',category:'Locale',pack:24,stock:240,cost:600,price:800,casePrice:18000,threshold:24,stockUnit:'bottle'});d.inventoryBaselines=[{productId:'p',quantity:240,at:'2026-01-01T00:00:00.000Z'}];return d;}
describe('offline previews for bottles, punishments and delayed payroll',()=>{
  it('deducts the reserve once, blocks a repeated allocation and restores a returned transfer offline',()=>{
    const source=fixture();source.reserveVersion=1;source.products[0].reserveStock=216;
    const input={id:uid(),managerId:manager.id,date:today(),note:'Neuf casiers confiés',lines:[{productId:'p',quantity:216}]};
    let data=applyCommand(source,{type:'manager.entrust',payload:input},admin);
    expect(data.products[0]).toMatchObject({stock:240,reserveStock:0});
    expect(()=>applyCommand(data,{type:'manager.entrust',payload:{...input,id:uid()}},admin)).toThrow('Réserve insuffisante');
    data=applyCommand(data,{type:'manager.reverse',payload:{id:input.id,reason:'Retour de toute la remise'}},admin);
    expect(data.products[0]).toMatchObject({stock:240,reserveStock:216});
    data=applyCommand(data,{type:'stock.supply',payload:{productId:'p',quantity:24,date:today(),note:'Fournisseur',supplier:'Fournisseur'}},admin);
    expect(data.products[0]).toMatchObject({stock:264,reserveStock:240});
  });
  it('requires counting an unknown legacy reserve before allocating quantities',()=>{
    const source=fixture();source.reserveVersion=1;source.products[0].reserveStock=null;
    const command={type:'manager.entrust' as const,payload:{id:uid(),managerId:manager.id,date:today(),note:'Remise après comptage',lines:[{productId:'p',quantity:24}]}};
    expect(()=>applyCommand(source,command,admin)).toThrow('Comptez d’abord');
    const counted=applyCommand(source,{type:'stock.reserve',payload:{productId:'p',date:today(),actual:24,note:'Réserve réelle'}},admin);
    expect(applyCommand(counted,command,admin).products[0]).toMatchObject({stock:240,reserveStock:0});
  });
  it('records repeat product takes and reconciles one combined daily total per server',()=>{
    let d=fixture();d.managerLedger.push({id:uid(),managerId:admin.id,date:today(),kind:'entrust',merchandiseDelta:10000,cashDelta:0,momoDelta:0,employeeDebt:0,note:'Marchandise du comptoir'});
    d=applyCommand(d,{type:'sheet.issue',payload:{id:'take-one',date:today(),employeeId:'e',merchandiseValue:1000}},admin);
    d=applyCommand(d,{type:'sheet.issue',payload:{id:'take-two',date:today(),employeeId:'e',merchandiseValue:2000}},admin);
    expect(d.sheets.map(s=>s.merchandiseValue)).toEqual([1000,2000]);
    d=applyCommand(d,{type:'day.close',payload:{date:today(),note:'',collections:[{employeeId:'e',cash:2000,momo:500,expense:0,expenseNote:'',clientCredits:[]}]}},admin);
    expect(d.sheets.map(s=>s.collectionStatus)).toEqual(['recorded','recorded']);
    expect(d.sheets.reduce((sum,s)=>sum+s.cash,0)).toBe(2000);
    expect(d.sheets.reduce((sum,s)=>sum+s.momo,0)).toBe(500);
    expect(d.sheets.reduce((sum,s)=>sum+s.shortage,0)).toBe(500);
    expect(d.debts.find(debt=>debt.kind==='shortage')?.amount).toBe(500);
    expect(d.managerLedger.filter(entry=>entry.kind==='sales')).toHaveLength(2);
    expect(d.managerLedger.filter(entry=>entry.kind==='collection')).toHaveLength(1);
  });
  it('keeps 1000 for three bottles exact, rounds only final totals and freezes saved tariffs', () => {
    const source=fixture();source.products[0]={...source.products[0],price:1000,priceQuantity:3,casePrice:8000};
    expect(pricedAmount(3,1000,3)).toBe(1000);expect(pricedAmount(6,1000,3)).toBe(2000);expect(pricedAmount(1,1000,3)).toBe(333);expect(pricedAmount(2,1000,3)).toBe(667);expect(pricedAmount(1000000000,1000000000,1000)).toBe(1000000000000000);
    expect(stockValue(source.products[0],6)).toBe(2000);expect(custodyValue(source.products[0],27)).toBe(9000);
    let data=applyCommand(source,{type:'stock.supply',payload:{productId:'p',quantity:6,date:today(),note:'Fournisseur lot',supplier:'Fournisseur'}},admin);
    data=applyCommand(data,{type:'inventory.record',payload:{id:uid(),date:today(),kind:'periodic',note:'Comptage du lot',lines:[{productId:'p',actual:240}]}},admin);
    const receipt=structuredClone(data.stockReceipts![0]),inventory=structuredClone(data.inventories![0]);
    data=applyCommand(data,{type:'product.update',payload:{...data.products[0],price:2000,priceQuantity:1}},admin);
    expect(receipt.priceQuantity).toBe(3);expect(inventory.lines[0].priceQuantity).toBe(3);expect(data.stockReceipts![0]).toEqual(receipt);expect(data.inventories![0]).toEqual(inventory);
  });
  it('saves separate manager points and only closes the whole day after the last pending account',()=>{
    let d=fixture();for(const managerId of [admin.id,manager.id])d.managerLedger.push({id:uid(),managerId,date:today(),kind:'entrust',merchandiseDelta:10000,cashDelta:0,momoDelta:0,employeeDebt:0,note:'Remise'});
    d=applyCommand(d,{type:'sheet.issue',payload:{id:'take-admin',date:today(),employeeId:'e',merchandiseValue:1000}},admin);
    d=applyCommand(d,{type:'sheet.issue',payload:{id:'take-manager',date:today(),employeeId:'e',merchandiseValue:2000}},manager);
    expect(()=>applyCommand(d,{type:'day.close',payload:{date:today(),note:'',collections:[{employeeId:'e',managerId:admin.id,cash:1000,momo:0,expense:0,expenseNote:'',clientCredits:[]}]}},manager)).toThrow('autre compte');
    d=applyCommand(d,{type:'day.close',payload:{date:today(),note:'',collections:[{employeeId:'e',cash:1500,momo:0,expense:200,expenseNote:'Transport justifié',clientCredits:[{client:'Client Koffi',contact:'97000000',amount:200}]}]}},manager);
    expect(d.closures).toHaveLength(0);expect(d.sheets.find(s=>s.id==='take-manager')).toMatchObject({shortage:100,credit:200});
    expect(()=>applyCommand(d,{type:'sheet.issue',payload:{id:uid(),date:today(),employeeId:'e',merchandiseValue:500}},manager)).toThrow('déjà enregistré');
    d=applyCommand(d,{type:'day.close',payload:{date:today(),note:'',collections:[{employeeId:'e',cash:1000,momo:0,expense:0,expenseNote:'',clientCredits:[]}]}},admin);
    expect(d.closures).toHaveLength(1);expect(d.managerLedger.filter(l=>l.kind==='collection').map(l=>l.managerId).sort()).toEqual([admin.id,manager.id].sort());
  });
  it('uses the connected person for new sheets even if another manager id is supplied', () => {
    const source=fixture();source.managerLedger.push({id:uid(),managerId:admin.id,date:today(),kind:'entrust',merchandiseDelta:10000,cashDelta:0,momoDelta:0,employeeDebt:0,note:'Comptoir personnel'});
    const data=applyCommand(source,{type:'sheet.create',payload:{id:uid(),mode:'amount',managerAssignment:'connected',managerId:manager.id,date:today(),employeeId:'e',merchandiseValue:1000,lines:[],cash:1000,momo:0,expense:0,expenseNote:'',deposit:0,credit:0,client:'',clientCredits:[],note:'',shortage:0,status:'validated',createdAt:''}},admin);
    expect(data.sheets[0].managerId).toBe(admin.id);expect(data.managerLedger.at(-1)?.managerId).toBe(admin.id);
  });
  it('freezes case prices in custody history when the catalogue changes later', () => {
    const source = fixture();
    let data = applyCommand(source, { type: 'manager.entrust', payload: { id: uid(), managerId: manager.id, date: today(), note: 'Remise avec tarif casier', lines: [{ productId: 'p', quantity: 27 }] } }, admin);
    expect(data.managerLedger[0].lines?.[0]).toMatchObject({ quantity: 27, price: 800, pack: 24, casePrice: 18000, amount: 20400 });
    const history = structuredClone(data.managerLedger[0]);
    data = applyCommand(data, { type: 'product.update', payload: { ...data.products[0], price: 1500, casePrice: 30000, pack: 12 } }, admin);
    expect(data.managerLedger[0]).toEqual(history);
    expect(data.managerLedger[0].merchandiseDelta).toBe(20400);
    expect(data.products[0].stock).toBe(240);
  });
  it('supports a partial case and preserves explicit case-sale pricing',()=>{
  const d=fixture();expect(bottles(10,2)).toBe(242);expect(quantityLabel(d.products[0],242)).toBe('10 casiers 2 bouteilles');expect(bottles(0,7)).toBe(7);
  const next=applyCommand(d,{type:'sheet.create',payload:{id:uid(),date:today(),employeeId:'e',mode:'products',lines:[{productId:'p',received:30,sold:24,casesSold:1,price:1,cost:1}],cash:18000,momo:0,expense:0,expenseNote:'',deposit:0,credit:0,client:'',note:'',shortage:0,status:'validated',createdAt:''}},admin);
  expect(next.products[0].stock).toBe(216);expect(next.sheets[0].lines[0].amount).toBe(18000);expect(next.sheets[0].shortage).toBe(0);expect(d.products[0].stock).toBe(240);
  });
  it('values unsold bottles at their bottle price when a case discount was used',()=>{
   const d=fixture();
   const next=applyCommand(d,{type:'sheet.create',payload:{id:uid(),date:today(),employeeId:'e',mode:'products',lines:[{productId:'p',received:30,sold:24,casesSold:1,price:1,cost:1}],cash:18000,momo:0,expense:0,expenseNote:'',deposit:0,credit:0,client:'',note:'',shortage:0,status:'validated',createdAt:''}},admin);
   expect(remainingValue(next.sheets[0])).toBe(4800);
  });
 it('replays a dependent supply and inventory as 88 inferred sales',()=>{
  const d=fixture();const queue:QueuedCommand[]=[{id:uid(),createdAt:'2026-02-01T10:00:00.000Z',command:{type:'stock.supply',payload:{productId:'p',date:'2026-02-01',quantity:48,note:'Sobebra Cotonou',supplier:'Sobebra',purchaseAmount:28800}}},{id:uid(),createdAt:'2026-02-01T11:00:00.000Z',command:{type:'inventory.record',payload:{id:uid(),date:'2026-02-01',kind:'periodic',note:'Inventaire hebdomadaire',lines:[{productId:'p',actual:200}]}}}];
  const result=projectPending(d,queue,admin);expect(result.blocked).toBeUndefined();expect(result.data.inventories?.[0].lines[0].sold).toBe(88);expect(d.products[0].stock).toBe(240);
 });
 it('previews January due February 5 with a 23,000 net and immutable versions',()=>{
  let d=fixture();const fine=uid(),period=uid();d=applyCommand(d,{type:'debt.create',payload:{id:uid(),employeeId:'e',date:'2026-01-10',kind:'shortage',amount:5000,balance:5000,note:'Manquant'}},admin);
  d=applyCommand(d,{type:'punishment.propose',payload:{id:fine,employeeId:'e',date:'2026-01-20',month:'2026-01',kind:'fine',amount:2000,reason:'Retard répété'}},manager);
  expect(()=>applyCommand(d,{type:'punishment.validate',payload:{id:fine}},manager)).toThrow('rôle');
  d=applyCommand(d,{type:'punishment.validate',payload:{id:fine}},admin);d=applyCommand(d,{type:'payroll.open',payload:{id:period,employeeId:'e',month:'2026-01'}},admin);
  expect(newPayPeriod(d,d.employees[0],'2026-01',uid()).scheduledOn).toBe('2026-02-05');expect(calculatePeriod(d,d.payPeriods![0]).net).toBe(23000);
  d=applyCommand(d,{type:'payroll.close',payload:{id:period,bonus:0}},admin);const first=structuredClone(d.payslips![0]);d=applyCommand(d,{type:'payroll.payment',payload:{id:uid(),periodId:period,amount:10000,date:'2026-02-05',method:'cash'}},admin);
  expect(paidAmount(d,d.payPeriods![0])).toBe(10000);expect(periodState(d,d.payPeriods![0])).toBe('Partiellement payée');expect(d.payslips![0]).toEqual(first);expect(d.payslips![1].previousSlipId).toBe(first.id);
  d=applyCommand(d,{type:'payroll.payment',payload:{id:uid(),periodId:period,amount:13000,date:'2026-02-06',method:'momo'}},admin);const debt=d.debts.find(x=>x.kind==='shortage')!;d=applyCommand(d,{type:'debt.settle',payload:{id:debt.id,amount:2000,date:'2026-02-08',method:'cash',note:'Client revenu après la paie'}},admin);expect(d.debts.find(x=>x.id===debt.id)?.balance).toBe(0);expect(d.debtRecoveries?.[0].amount).toBe(2000);expect(d.payAdjustments?.[0]).toMatchObject({month:'2026-02',amount:2000});
 });
 it('creates realistic demo data with all 17 products, paid periods and an open debt history',()=>{
  const d=createDemoData();expect(d.featureVersion).toBe(4);expect(d.products).toHaveLength(17);expect(d.products.find(p=>p.name==='Voddy')).toMatchObject({family:'other',stock:100,price:1000});
  expect(d.payslips?.some(s=>s.snapshot.paidHistory.length>0&&s.snapshot.debts.length>0)).toBe(true);expect(d.payPeriods?.length).toBe(3);
 });
});
