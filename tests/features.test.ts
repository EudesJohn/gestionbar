import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Data } from '../src/types';
import { today } from '../src/lib/format';

let db: PGlite;
const admin = randomUUID(), manager = randomUUID();
const legacyBeer=randomUUID(),legacyVoddy=randomUUID();
const sessions = new Map<string, string>();
async function user(id = admin) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id) })]);
}
async function command(type: string, payload: object, id = randomUUID()) { return db.query('select public.apply_command($1,$2::jsonb)', [id, JSON.stringify({ type, payload })]); }
async function snapshot() { return (await db.query<{ result: { data: Data } }>('select public.get_snapshot() result')).rows[0].result.data; }
async function product(name: string, stock = 240, other = false) {
  const id = randomUUID();
  await command('product.create', { id, name: `${name} ${id.slice(0, 6)}`, family: other ? 'other' : 'sobebra', category: 'Locale', pack: other ? 1 : 24, cost: 600, price: other ? 1000 : 800, casePrice: other ? undefined : 19200, stock, threshold: 24 });
  return id;
}
async function employee(salary = 30000) {
  const id = randomUUID();await command('employee.create', { id, name: 'Grâce Adjovi', phone: '+229 01 97 12 34 56', sponsor: 'Mme Dossou', hiredOn: '2026-01-01', salary, color: '#dddddd', restDay: [1,2,3,4,5,6].find(day => day !== new Date(`${today()}T12:00:00Z`).getUTCDay())! });return id;
}
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    grant usage on schema auth,public to anon,authenticated;grant execute on function auth.uid(),auth.jwt() to anon,authenticated;`);
  const migrations = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(migrations)).filter(f => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    if(file==='202611170007_disable_mfa_temporarily.sql'){
      await db.query("insert into public.products(id,name,category,pack,cost,price,stock,threshold,stock_unit) values($1,'Beaufort historique','Locale',1,14400,19200,10,2,'case'),($2,'Voddy historique','Locale',24,12000,24000,4,1,'case')",[legacyBeer,legacyVoddy]);
      await db.query("insert into public.stock_movements(date,product_id,quantity,type,note) values('2026-01-01',$1,10,'supply','Historique dix casiers')",[legacyBeer]);
    }
  }
  for (const [id, role] of [[admin, 'admin'], [manager, 'manager']]) {
    await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${role}@test.invalid`]);
    await db.query('update public.profiles set role=$2 where id=$1', [id, role]);
    const sid = randomUUID(); sessions.set(id, sid); await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sid, id]);
  }
  // Exercise the retained legacy workflows before the controlled-entry cutoff.
  // The direct workflow on and after activation is covered in sql-release.test.
  await db.exec('update public.bar_settings set attendance_starts_on=public.local_day()+1,daily_receipt_starts_on=public.local_day()+1 where id=1');
  await db.exec('set role authenticated'); await user();
}, 60000);
afterAll(async () => { await db?.close(); });
afterEach(async () => { await user(); });
describe.sequential('new business requirements in PostgreSQL', () => {
  it('prices three bottles at 1000 exactly across sales, custody, receipts and inventories and freezes their tariff', async () => {
    const pid = await product('Lot de trois'), eid = await employee(), date = today(), sheetId = randomUUID();
    const current = (await snapshot()).products.find(p => p.id === pid)!;
    await command('product.update', { ...current, price: 1000, priceQuantity: 3, casePrice: 8000, cost: 200 });
    await command('manager.entrust', { id: randomUUID(), managerId: manager, date, note: 'Un lot de trois bouteilles', lines: [{ productId: pid, quantity: 3 }] });
    await command('stock.supply', { productId: pid, quantity: 6, date, supplier: 'Fournisseur test', note: 'Livraison par six', purchaseAmount: 1200 });
    await command('sheet.create', { id: sheetId, mode: 'products', date, employeeId: eid, lines: [{ productId: pid, received: 6, sold: 6 }], cash: 2000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', note: '' });
    await command('inventory.record', { id: randomUUID(), date, kind: 'periodic', note: 'Comptage du tarif par lot', lines: [{ productId: pid, actual: 237 }] });
    let data = await snapshot();
    expect(data.pricingVersion).toBe(1);
    expect(data.sheets.find(s => s.id === sheetId)?.lines[0]).toMatchObject({ price: 1000, priceQuantity: 3, amount: 2000 });
    expect(data.managerLedger.find(e => e.lines?.[0]?.productId === pid)).toMatchObject({ merchandiseDelta: 1000, lines: [{ price: 1000, priceQuantity: 3, amount: 1000 }] });
    expect(data.stockReceipts?.find(r => r.productId === pid)).toMatchObject({ price: 1000, priceQuantity: 3 });
    expect(data.inventories?.at(-1)?.lines[0]).toMatchObject({ sold: 9, price: 1000, priceQuantity: 3 });
    const stats = (await db.query<{ result: { products: { id: string; sales: number; gain: number }[] } }>('select public.inventory_statistics($1,$1,null) result', [date])).rows[0].result;
    expect(stats.products.find(p => p.id === pid)).toMatchObject({ sales: 3000, gain: 1200 });
    const history = { sheets: data.sheets, receipts: data.stockReceipts, inventories: data.inventories, ledger: data.managerLedger };
    await command('product.update', { ...data.products.find(p => p.id === pid)!, price: 1200, priceQuantity: 1 });
    data = await snapshot();
    expect({ sheets: data.sheets, receipts: data.stockReceipts, inventories: data.inventories, ledger: data.managerLedger }).toEqual(history);
    expect((await db.query<{ n: number }>('select public.priced_amount(6,1000,3)::integer n')).rows[0].n).toBe(2000);
    expect((await db.query<{ n: number }>('select public.priced_amount(1,1000,3)::integer n')).rows[0].n).toBe(333);
  });
  it('assigns a new connected sheet to the signed-in account and preserves old request assignment', async () => {
    const pid = await product('Compte connecté'), eid = await employee(), date = today(), id = randomUUID();
    await command('manager.entrust', { id: randomUUID(), managerId: admin, date, note: 'Comptoir du compte connecté', lines: [{ productId: pid, quantity: 10 }] });
    const payload = { id, mode: 'amount', managerAssignment: 'connected', managerId: manager, date, employeeId: eid, merchandiseValue: 1000, importedValue: null, cash: 1000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', clientCredits: [], note: '' };
    const request = randomUUID(); await command('sheet.create', payload, request); await command('sheet.create', payload, request);
    const data = await snapshot();
    expect(data.connectedManagerVersion).toBe(1);
    expect(data.sheets.find(s => s.id === id)?.managerId).toBe(admin);
    expect(data.managerLedger.filter(e => e.sheetId === id)).toHaveLength(1);
    await command('manager.deposit', { id: randomUUID(), managerId: admin, date, amount: 500, method: 'cash', note: 'Dépôt de mon compte' });
    const otherEmployee = await employee();
    await user(manager);
    const otherId = randomUUID();
    await command('sheet.create', { ...payload, id: otherId, employeeId: otherEmployee, managerId: admin });
    expect((await snapshot()).sheets.find(s => s.id === otherId)?.managerId).toBe(manager);
    await user();
  });
  it('records repeated product takes and settles a single end-of-day point per server', async () => {
    const pid=await product('Prises répétées'),eid=await employee(),date='2026-01-04';
    await command('manager.entrust',{id:randomUUID(),managerId:admin,date,note:'Marchandise confiée au compte admin',lines:[{productId:pid,quantity:12}]});
    const first=randomUUID(),second=randomUUID();
    await command('sheet.issue',{id:first,date,employeeId:eid,merchandiseValue:1000});
    await command('sheet.issue',{id:second,date,employeeId:eid,merchandiseValue:2000});
    let data=await snapshot();expect(data.sheets.filter(s=>s.employeeId===eid&&s.collectionStatus==='pending')).toHaveLength(2);
    const request=randomUUID(),point={date,note:'Service du dimanche',collections:[{employeeId:eid,cash:2000,momo:500,expense:0,expenseNote:'',clientCredits:[]}]};
    await command('day.close',point,request);await command('day.close',point,request);
    data=await snapshot();const takes=data.sheets.filter(s=>s.employeeId===eid&&s.date===date);
    expect(takes.map(s=>s.merchandiseValue).sort()).toEqual([1000,2000]);expect(takes.every(s=>s.collectionStatus==='recorded')).toBe(true);
    expect(takes.reduce((sum,s)=>sum+s.cash,0)).toBe(2000);expect(takes.reduce((sum,s)=>sum+s.momo,0)).toBe(500);expect(takes.reduce((sum,s)=>sum+s.shortage,0)).toBe(500);
    expect(data.debts.find(d=>d.employeeId===eid&&d.kind==='shortage')?.amount).toBe(500);
    expect(data.managerLedger.filter(e=>e.sheetId===first||e.sheetId===second).filter(e=>e.kind==='sales')).toHaveLength(2);
    expect(new Set(takes.map(s=>s.collectionSheetId)).size).toBe(1);
    expect(data.managerLedger.filter(e=>e.kind==='collection'&&takes.some(s=>s.id===e.sheetId))).toHaveLength(1);
  });
  it('migrates existing case units and prices without rewriting original movements',async()=>{
    const data=await snapshot();expect(data.products.find(p=>p.id===legacyBeer)).toMatchObject({family:'sobebra',pack:24,cost:600,price:800,casePrice:19200,stock:240});expect(data.products.find(p=>p.id===legacyVoddy)).toMatchObject({family:'other',pack:1,cost:500,price:1000,stock:96});
    expect(data.movements.find(m=>m.productId===legacyBeer)?.quantity).toBe(240);
    await db.exec('reset role');expect((await db.query<{n:number}>('select quantity::integer n from public.stock_movements where product_id=$1',[legacyBeer])).rows[0].n).toBe(10);await db.exec('set role authenticated');await user();
  });
  it('keeps each manager point separate, closes after the last account, and rejects receipt collisions atomically',async()=>{
    const pid=await product('Deux comptes',240,true),eid=await employee(),date='2026-01-11';
    for(const mid of [admin,manager])await command('manager.entrust',{id:randomUUID(),managerId:mid,date,note:'Remise pour deux comptes',lines:[{productId:pid,quantity:10}]});
    const first=randomUUID(),second=randomUUID(),takeRequest=randomUUID();
    const take={id:first,date,employeeId:eid,merchandiseValue:1000};
    await command('sheet.issue',take,takeRequest);await command('sheet.issue',take,takeRequest);
    await expect(command('sheet.issue',{...take,id:randomUUID(),merchandiseValue:2000},takeRequest)).rejects.toThrow('Identifiant');
    await user(manager);await command('sheet.issue',{id:second,date,employeeId:eid,merchandiseValue:2000});
    await expect(command('day.close',{date,note:'',collections:[{employeeId:eid,managerId:admin,cash:1000,momo:0,expense:0,expenseNote:'',clientCredits:[]}]})).rejects.toThrow('autre compte');
    const request=randomUUID(),point={date,note:'Deux comptes du jour',collections:[{employeeId:eid,cash:1500,momo:0,expense:200,expenseNote:'Transport justifié',clientCredits:[{client:'Client Koffi',contact:'97000000',amount:200}]}]};
    await command('day.close',point,request);await command('day.close',point,request);
    let data=await snapshot();expect(data.closures.some(c=>c.date===date)).toBe(false);expect(data.sheets.find(s=>s.id===second)).toMatchObject({cash:1500,expense:200,credit:200,shortage:100,collectionStatus:'recorded'});
    await expect(command('sheet.issue',{id:randomUUID(),date,employeeId:eid,merchandiseValue:1000})).rejects.toThrow('déjà enregistré');
    await user();const before=await snapshot();
    await expect(command('day.close',{date,note:'',collections:[{employeeId:eid,cash:1500,momo:0,expense:0,expenseNote:'',clientCredits:[]}]})).rejects.toThrow('dépasse');
    expect(await snapshot()).toEqual(before);
    await command('day.close',{date,note:'Clôture des deux comptes',collections:[{employeeId:eid,managerId:admin,cash:1000,momo:0,expense:0,expenseNote:'',clientCredits:[]}]});
    data=await snapshot();expect(data.closures.some(c=>c.date===date)).toBe(true);
    expect(data.managerLedger.filter(l=>l.kind==='collection'&&[first,second].includes(l.sheetId||''))).toHaveLength(2);
    expect(data.managerLedger.find(l=>l.kind==='collection'&&l.sheetId===first)).toMatchObject({managerId:admin,cashDelta:1000});
    expect(data.managerLedger.find(l=>l.kind==='collection'&&l.sheetId===second)).toMatchObject({managerId:manager,cashDelta:1500,employeeDebt:300});
    await command('manager.deposit',{id:randomUUID(),managerId:admin,date,amount:500,method:'cash',note:'Dépôt après le point'});
    expect((await snapshot()).managerLedger.at(-1)).toMatchObject({kind:'deposit',cashDelta:-500});
  });
  it('completes product quantities once after the point without editing its finances or closure metadata',async()=>{
    const date='2026-01-04',pid=await product('Complément quotidien',240,true),before=await snapshot();
    const request=randomUUID(),payload={date,productTotals:[{productId:pid,sold:3,casesSold:0}]};
    await command('day.products',payload,request);await command('day.products',payload,request);
    const data=await snapshot();expect(data.closures.find(c=>c.date===date)).toMatchObject({...before.closures.find(c=>c.date===date),productTotals:[{productId:pid,sold:3,amount:3000,costAmount:1800}]});
    expect(data.sheets).toEqual(before.sheets);expect(data.debts).toEqual(before.debts);expect(data.managerLedger).toEqual(before.managerLedger);expect(data.products).toEqual(before.products);
    await expect(command('day.products',payload)).rejects.toThrow('déjà enregistré');
    await db.exec('reset role');await expect(db.query("update public.day_closures set note='Modification non autorisée' where date=$1",[date])).rejects.toThrow('interdite');await db.exec('set role authenticated');await user();
  });
  it('stores 10 cases and 2 bottles as 242 and permits 7 loose bottles', async () => {
    expect((await db.query<{ n: number }>('select public.bottles(10,2,24)::integer n')).rows[0].n).toBe(242);
    expect((await db.query<{ result: object }>('select public.stock_parts(242,24) result')).rows[0].result).toEqual({ cases: 10, bottles: 2 });
    expect((await db.query<{ n: number }>('select public.bottles(0,7,24)::integer n')).rows[0].n).toBe(7);
    const id = await product('Beaufort', 242);
    expect((await snapshot()).products.find(p => p.id === id)?.stock).toBe(242);
  });
  it('calculates 240 + 48 - 200 = 88 and preserves the receipt and valuation', async () => {
    const id = await product('Comptage'); const date = today();
    await command('stock.supply', { productId: id, date, quantity: 48, purchaseAmount: 28800, supplier: 'Sobebra Cotonou', reference: 'BL 102', note: 'Deux casiers' });
    await command('inventory.record', { id: randomUUID(), date, kind: 'periodic', note: 'Comptage hebdomadaire', lines: [{ productId: id, actual: 200 }] });
    const data = await snapshot();
    expect(data.inventories?.at(-1)?.lines[0]).toMatchObject({ opening: 240, supplies: 48, counted: 200, sold: 88, gap: 88 });
    expect(data.stockReceipts?.at(-1)).toMatchObject({ quantity: 48, purchaseAmount: 28800, supplier: 'Sobebra Cotonou' });
    const physical=(await db.query<{result:{products:{id:string;units:number;gain:number}[]}}>('select public.inventory_statistics($1,$1,null) result',[date])).rows[0].result;expect(physical.products.find(p=>p.id===id)).toMatchObject({units:88,gain:17600});
    const voddy = await product('Voddy', 100, true);
    expect((await db.query<{ n: number }>('select public.stock_value(100,1000)::integer n')).rows[0].n).toBe(100000);
    expect((await snapshot()).products.find(p => p.id === voddy)?.stock).toBe(100);
  });
  it('computes 24,000 FCFA gain, saves case prices, and ranks quantities in SQL', async () => {
    const eid = await employee();const pid = await product('Ventes', 240);const date = today();
    await command('sheet.create', { id: randomUUID(), mode: 'products', date, employeeId: eid, lines: [{ productId: pid, received: 130, sold: 120 }], cash: 96000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', note: '' });
    expect((await snapshot()).products.find(p => p.id === pid)?.stock).toBe(120);
    const result = await db.query<{ result: { products: { id: string; units: number; gain: number }[] } }>('select public.sales_statistics($1,$1,null) result', [date]);
    expect(result.rows[0].result.products.find(p => p.id === pid)).toMatchObject({ units: 120, gain: 24000 });
    expect((await db.query<{ n: number }>('select public.product_gain(120,600,800)::integer n')).rows[0].n).toBe(24000);
  });
  it('reverses a product sheet with shortage and credit exactly once, preserving its audit and restoring stock', async () => {
    const eid = await employee(), pid = await product('Correction avec dettes'), id = randomUUID();
    await command('sheet.create', { id, mode: 'products', date: today(), employeeId: eid, lines: [{ productId: pid, received: 12, sold: 10 }], cash: 5000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 1000, client: 'Client test correction', note: '' });
    const before = await snapshot();
    expect(before.products.find(p => p.id === pid)?.stock).toBe(230);
    expect(before.debts.filter(d => d.sheetId === id).map(d => d.balance).sort()).toEqual([1000, 2000]);
    const request = randomUUID(), correction = { id, reason: 'Erreur de saisie confirmée au contrôle' };
    await command('sheet.reverse', correction, request);
    await command('sheet.reverse', correction, request);
    const after = await snapshot(), debts = after.debts.filter(d => d.sheetId === id);
    expect(after.sheets.find(s => s.id === id)).toMatchObject({ status: 'reversed', reversalReason: correction.reason });
    expect(after.products.find(p => p.id === pid)?.stock).toBe(240);
    expect(debts).toHaveLength(2); expect(debts.every(d => d.balance === 0)).toBe(true);
    expect(after.settlements.filter(s => debts.some(d => d.id === s.debtId))).toHaveLength(2);
    expect(after.movements.filter(m => m.sheetId === id && m.type === 'reversal')).toHaveLength(1);
    await expect(command('sheet.reverse', correction)).rejects.toThrow('annulée');
    expect(after.audit.some(a => a.action === 'sheet.reverse')).toBe(true);
  });
  it('keeps a product sheet unchanged when one of its debts was partially repaid', async () => {
    const eid = await employee(), pid = await product('Correction après règlement'), id = randomUUID();
    await command('sheet.create', { id, mode: 'products', date: today(), employeeId: eid, lines: [{ productId: pid, received: 10, sold: 10 }], cash: 6000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', note: '' });
    const debt = (await snapshot()).debts.find(d => d.sheetId === id)!;
    await command('debt.settle', { id: debt.id, amount: 500, date: today(), method: 'cash', note: 'Remboursement partiel' });
    await expect(command('sheet.reverse', { id, reason: 'Tentative après remboursement' })).rejects.toThrow('règlement');
    const data = await snapshot();
    expect(data.sheets.find(s => s.id === id)?.status).toBe('validated');
    expect(data.products.find(p => p.id === pid)?.stock).toBe(230);
    expect(data.debts.find(d => d.id === debt.id)?.balance).toBe(1500);
  });
  it('stores the actual custody case price without rewriting an earlier ledger entry', async () => {
    const pid = await product('Remise au tarif casier'), id = randomUUID();
    const current = (await snapshot()).products.find(p => p.id === pid)!;
    await command('product.update', { ...current, price: 1000, casePrice: 21000 });
    await command('manager.entrust', { id, managerId: manager, date: today(), note: 'Remise avec casier et bouteilles', lines: [{ productId: pid, quantity: 27 }] });
    const entry = structuredClone((await snapshot()).managerLedger.find(e => e.id === id)!);
    expect(entry).toMatchObject({ merchandiseDelta: 24000, lines: [{ quantity: 27, price: 1000, pack: 24, casePrice: 21000, amount: 24000 }] });
    await command('product.update', { ...current, price: 1500, casePrice: 30000 });
    expect((await snapshot()).managerLedger.find(e => e.id === id)).toEqual(entry);
  });
  it('only an admin validates fines, and records immutable cancellation history', async () => {
    const eid = await employee();const id = randomUUID();await user(manager);
    await command('punishment.propose', { id, employeeId: eid, date: '2026-01-20', month: '2026-01', kind: 'fine', amount: 2000, reason: 'Retard répété au service' });
    await expect(command('punishment.validate', { id })).rejects.toThrow('administrateur');
    await expect(command('employee.salary', { id: eid, salary: 1 })).rejects.toThrow('administrateur');
    await user();await command('punishment.validate', { id });
    expect((await snapshot()).punishments?.find(p => p.id === id)?.status).toBe('validated');
    await command('punishment.cancel', { id, reason: 'Justificatif accepté par le responsable' });
    expect((await snapshot()).punishments?.find(p => p.id === id)).toMatchObject({ status: 'cancelled', cancellationReason: 'Justificatif accepté par le responsable' });
    await db.exec('reset role');await expect(db.query('delete from public.punishments where id=$1', [id])).rejects.toThrow('suppression');await db.exec('set role authenticated');await user();
  });
  it('separates January work, February 5 due date and partial/full payment, net 23,000', async () => {
    const eid = await employee();const fine = randomUUID(),period = randomUUID();
    await command('debt.create', { id: randomUUID(), employeeId: eid, date: '2026-01-18', kind: 'shortage', amount: 5000, note: 'Manquant du service' });
    await command('punishment.propose', { id: fine, employeeId: eid, date: '2026-01-20', month: '2026-01', kind: 'fine', amount: 2000, reason: 'Absence de justification' });
    await command('punishment.validate', { id: fine });await command('payroll.open', { id: period, employeeId: eid, month: '2026-01' });
    expect((await snapshot()).payPeriods?.find(p => p.id === period)).toMatchObject({ scheduledOn: '2026-02-05', startsOn: '2026-01-01', endsOn: '2026-01-31' });
    await command('payroll.close', { id: period, bonus: 0 });
    expect((await snapshot()).payPeriods?.find(p => p.id === period)).toMatchObject({ base: 30000, deductions: 7000, net: 23000, daysWorked: 31 });
    await expect(command('payroll.payment', { id: randomUUID(), periodId: period, amount: 10000, date: '2026-02-04', method: 'cash' })).rejects.toThrow('prévu');
    const request = randomUUID(),payment = { id: randomUUID(), periodId: period, amount: 10000, date: '2026-02-05', method: 'cash' };
    await command('payroll.payment', payment, request);await command('payroll.payment', payment, request);
    expect((await snapshot()).payslips?.at(-1)?.snapshot).toMatchObject({ paid: 10000, remaining: 13000, actualPaidOn: '2026-02-05' });
    await command('payroll.payment', { id: randomUUID(), periodId: period, amount: 13000, date: '2026-02-07', method: 'momo' });
    let data = await snapshot();const slip = data.payslips?.at(-1)!;expect(slip.snapshot).toMatchObject({ paid: 23000, remaining: 0 });
    expect(data.debts.filter(d => d.employeeId === eid).every(d => d.balance === 0)).toBe(true);
    await command('payroll.correct', { id: period, net: 24000, reason: 'Prime complémentaire justifiée' });
    data=await snapshot();expect(data.payslips?.at(-1)?.previousSlipId).toBe(slip.id);expect(data.payslips?.find(s => s.id === slip.id)?.snapshot.effectiveNet).toBe(23000);
    await db.exec('reset role');await expect(db.query("update public.pay_periods set net=1 where id=$1",[period])).rejects.toThrow('validée');await expect(db.query('delete from public.payslips')).rejects.toThrow('suppression');await db.exec('set role authenticated');await user();
  });
  it('regularizes a debt repaid after closure in the next period without double deduction', async () => {
    const eid=await employee(),debt=randomUUID(),jan=randomUUID(),feb=randomUUID();
    await command('debt.create',{id:debt,employeeId:eid,date:'2026-01-10',kind:'shortage',amount:5000,note:'Manquant de la serveuse'});
    await command('payroll.open',{id:jan,employeeId:eid,month:'2026-01'});await command('payroll.close',{id:jan,bonus:0});
    await command('debt.settle',{id:debt,amount:2000,date:'2026-02-02',method:'momo',note:'Règlement après clôture'});
    let data=await snapshot();expect(data.payAdjustments?.find(a=>a.employeeId===eid)).toMatchObject({month:'2026-02',amount:2000,originPeriodId:jan});
    await command('payroll.payment',{id:randomUUID(),periodId:jan,amount:25000,date:'2026-02-05',method:'cash'});
    await command('payroll.open',{id:feb,employeeId:eid,month:'2026-02'});await command('payroll.close',{id:feb,bonus:0});
    data=await snapshot();expect(data.payPeriods?.find(p=>p.id===feb)).toMatchObject({base:30000,deductions:0,adjustments:2000,net:32000});
    expect(data.payslips?.at(-1)?.snapshot.paidHistory).toContainEqual({period:'2026-01',amount:25000,date:'2026-02-05'});
  });
  it('caps deductions, calculates prorata once, and counts overlapping unpaid days only once',async()=>{
    expect((await db.query<{n:number}>("select public.period_salary(30000,'2026-01-01','2026-01-31',true,0)::integer n")).rows[0].n).toBe(30000);
    expect((await db.query<{n:number}>("select public.period_salary(31000,'2026-01-16','2026-01-31',false,0)::integer n")).rows[0].n).toBe(16533);
    expect((await db.query<{n:object}>('select public.payroll_net(30000,0,50000,50,0) n')).rows[0].n).toEqual({deductions:15000,net:15000});
    const eid=await employee(),s=randomUUID(),period=randomUUID();
    await command('absence.create',{id:randomUUID(),employeeId:eid,startsOn:'2026-03-02',endsOn:'2026-03-03',reason:'Absence non rémunérée'});
    await command('punishment.propose',{id:s,employeeId:eid,date:'2026-03-01',kind:'suspension',amount:0,month:'2026-03',startsOn:'2026-03-03',endsOn:'2026-03-04',reason:'Mise à pied validée'});await command('punishment.validate',{id:s});
    await command('payroll.open',{id:period,employeeId:eid,month:'2026-03'});await command('payroll.close',{id:period,bonus:0});
    expect((await snapshot()).payPeriods?.find(p=>p.id===period)).toMatchObject({base:27000,unpaidDays:3,suspensionDays:2});
    await command('punishment.cancel',{id:s,reason:'Décision annulée après vérification'});
    expect((await snapshot()).payAdjustments?.find(a=>a.employeeId===eid)).toMatchObject({month:'2026-04',amount:1000,originPeriodId:period});
  });
  it('corrects a count and a delivery using inverse entries and keeps the original records',async()=>{
    const pid=await product('Écritures inverses',240),date=today(),iid=randomUUID();
    await command('stock.supply',{productId:pid,date,quantity:48,note:'Livraison à contrôler',supplier:'Sobebra',purchaseAmount:28800});
    const receipt=(await snapshot()).stockReceipts!.find(r=>r.productId===pid)!;
    await command('inventory.record',{id:iid,date,kind:'periodic',note:'Premier comptage',lines:[{productId:pid,actual:200}]});
    await expect(command('stock.receipt.reverse',{id:receipt.id,reason:'Erreur du bon de livraison'})).rejects.toThrow('comptage');
    await command('inventory.reverse',{id:iid,reason:'Erreur dans le comptage physique'});
    expect((await snapshot()).products.find(p=>p.id===pid)?.stock).toBe(288);
    await command('stock.receipt.reverse',{id:receipt.id,reason:'Erreur du bon de livraison'});
    const data=await snapshot();expect(data.products.find(p=>p.id===pid)?.stock).toBe(240);expect(data.inventories?.find(i=>i.id===iid)).toBeDefined();expect(data.stockReceipts?.find(r=>r.id===receipt.id)).toBeDefined();
    expect(data.stockReversals?.some(r=>r.inventoryId===iid)).toBe(true);expect(data.stockReversals?.some(r=>r.receiptId===receipt.id)).toBe(true);
    await expect(command('stock.receipt.reverse',{id:receipt.id,reason:'Deuxième annulation'})).rejects.toThrow('déjà');
  });
  it('prorates a departure made after opening a period and preserves its payment delay',async()=>{
    const eid=await employee(),period=randomUUID();await command('payroll.open',{id:period,employeeId:eid,month:'2026-04'});
    await command('employee.depart',{id:eid,date:'2026-04-15',reason:'Fin de contrat convenue'});await command('payroll.close',{id:period,bonus:0});
    expect((await snapshot()).payPeriods?.find(p=>p.id===period)).toMatchObject({endsOn:'2026-04-15',scheduledOn:'2026-04-20',base:15000});
  });
  it('refunds a cancelled fine on the next period even after the salary was fully paid',async()=>{
    const eid=await employee(),fine=randomUUID(),period=randomUUID();await command('punishment.propose',{id:fine,employeeId:eid,date:'2026-05-01',month:'2026-05',kind:'fine',amount:2000,reason:'Amende à réexaminer'});await command('punishment.validate',{id:fine});
    await command('payroll.open',{id:period,employeeId:eid,month:'2026-05'});await command('payroll.close',{id:period,bonus:0});await command('payroll.payment',{id:randomUUID(),periodId:period,amount:28000,date:'2026-06-05',method:'cash'});
    const slip=structuredClone((await snapshot()).payslips!.at(-1)!);await command('punishment.cancel',{id:fine,reason:'Amende annulée après enquête'});
    const data=await snapshot();expect(data.payAdjustments?.find(a=>a.employeeId===eid)).toMatchObject({month:'2026-06',amount:2000});expect(data.payslips?.find(s=>s.id===slip.id)).toEqual(slip);
  });
  it('regularizes an external repayment after the debt was already covered by a paid salary',async()=>{
    const eid=await employee(),debt=randomUUID(),period=randomUUID();await command('debt.create',{id:debt,employeeId:eid,date:'2026-06-10',kind:'shortage',amount:5000,note:'Manquant de la serveuse'});
    await command('payroll.open',{id:period,employeeId:eid,month:'2026-06'});await command('payroll.close',{id:period,bonus:0});await command('payroll.payment',{id:randomUUID(),periodId:period,amount:25000,date:'2026-07-05',method:'momo'});
    expect((await snapshot()).debts.find(d=>d.id===debt)?.balance).toBe(0);
    const request=randomUUID(),payment={id:debt,amount:5000,date:'2026-07-08',method:'cash',note:'Le client revient régler après la paie'};
    await command('debt.settle',payment,request);await command('debt.settle',payment,request);
    const data=await snapshot();expect(data.debts.find(d=>d.id===debt)?.balance).toBe(0);expect(data.debtRecoveries?.filter(r=>r.debtId===debt)).toHaveLength(1);expect(data.payAdjustments?.find(a=>a.employeeId===eid)).toMatchObject({month:'2026-07',amount:5000,originPeriodId:period});
    await expect(command('debt.settle',payment)).rejects.toThrow('remboursement');
  });
  it('settles reserved deductions when a correction makes an existing partial payment complete',async()=>{
    const eid=await employee(),debt=randomUUID(),period=randomUUID();await command('debt.create',{id:debt,employeeId:eid,date:'2026-08-10',kind:'shortage',amount:5000,note:'Manquant avant correction'});await command('payroll.open',{id:period,employeeId:eid,month:'2026-08'});await command('payroll.close',{id:period,bonus:0});await command('payroll.payment',{id:randomUUID(),periodId:period,amount:20000,date:'2026-09-05',method:'cash'});await command('payroll.correct',{id:period,net:20000,reason:'Correction documentée du net de la période'});
    const data=await snapshot();expect(data.debts.find(d=>d.id===debt)?.balance).toBe(0);expect(data.payslips?.at(-1)?.snapshot).toMatchObject({effectiveNet:20000,paid:20000,remaining:0});
  });

  it('déclare casses/fuites et valide le cycle d’inventaire sans double débit',async()=>{
    const date=today();
    const castel=await product('Castel cycle',72);
    const voddy=await product('Voddy cycle',100,true);
    const eid=await employee(60000);
    await db.exec('reset role');
    const freshManager=randomUUID(),sid=randomUUID();
    await db.query('insert into auth.users(id,email) values($1,$2)',[freshManager,'gerant-cycle@test.invalid']);
    await db.query("update public.profiles set role='manager' where id=$1",[freshManager]);
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[sid,freshManager]);
    sessions.set(freshManager,sid);
    await db.exec('set role authenticated');await user();
    await command('manager.entrust',{id:randomUUID(),managerId:freshManager,date,note:'Remise cycle',lines:[{productId:castel,quantity:48},{productId:voddy,quantity:50}]});
    let data=await snapshot();
    expect(data.lossVersion).toBe(1);expect(data.inventoryCycleVersion).toBe(1);
    expect(data.products.find(p=>p.id===castel)).toMatchObject({stock:72,reserveStock:24});
    // Casse comptoir par le gérant, fuite réserve par l'admin.
    await user(freshManager);
    await command('stock.loss',{id:randomUUID(),productId:voddy,quantity:2,reason:'casse',source:'counter',date,note:''});
    await expect(command('stock.loss',{id:randomUUID(),productId:castel,quantity:1,reason:'fuite',source:'reserve',date,note:''})).rejects.toThrow('administrateur');
    await user();
    await command('stock.loss',{id:randomUUID(),productId:castel,quantity:1,reason:'fuite',source:'reserve',date,note:''});
    data=await snapshot();
    expect(data.products.find(p=>p.id===castel)).toMatchObject({stock:71,reserveStock:23});
    expect(data.products.find(p=>p.id===voddy)).toMatchObject({stock:98,reserveStock:50});
    expect(data.movements.filter(m=>m.type==='loss')).toHaveLength(2);
    expect(data.debts.filter(d=>d.managerId===freshManager)).toHaveLength(0);
    // Théorique comptoir : Sobebra 48*800=38400 (casier 19200), autres 50000-2000=48000.
    const inventoryId=randomUUID();
    const payload={id:inventoryId,managerId:freshManager,date,actual:85400,chargeShortage:true,actualSobebra:37400,actualOther:48000,employeeId:eid,note:'Inventaire cycle'};
    const request=randomUUID();
    await command('manager.inventory',payload,request);
    await command('manager.inventory',payload,request); // rejeu idempotent
    data=await snapshot();
    expect(data.managerInventories.filter(i=>i.id===inventoryId)).toMatchObject([{expected:86400,actual:85400,shortage:1000,surplus:0,validated:true}]);
    expect(data.debts.filter(d=>d.managerInventoryId===inventoryId)).toMatchObject([{employeeId:eid,managerId:freshManager,balance:1000,kind:'shortage'}]);
    expect(data.managerLedger.filter(e=>e.kind==='inventory_adjustment'&&e.managerId===freshManager)).toHaveLength(1);
    // Inventaire physique après pertes : vendu déduit exclut les casses.
    await command('inventory.record',{id:randomUUID(),date,kind:'periodic',note:'Comptage après casse',lines:[{productId:voddy,actual:98}]});
    data=await snapshot();
    expect(data.inventories?.at(-1)?.lines[0]).toMatchObject({losses:2,counted:98});
  });
  it('enforces RLS, denies helper RPCs and audits every new validated object',async()=>{
    await user(manager);for(const action of ['payroll.open','payroll.close','payroll.payment','payroll.correct','employee.pay-delay','absence.create','inventory.reverse','stock.receipt.reverse'])await expect(command(action,{id:randomUUID()})).rejects.toThrow('administrateur');
    await db.exec('reset role');const tables=await db.query<{name:string;rls:boolean;policies:number;write:boolean}>(`select c.relname name,c.relrowsecurity rls,(select count(*)::integer from pg_policy where polrelid=c.oid) policies,has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE') write from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relname in ('stock_receipts','inventory_sessions','inventory_lines','inventory_baselines','punishments','pay_periods','salary_payments','payslips','pay_corrections','pay_adjustments','stock_reversals')`);
    expect(tables.rows).toHaveLength(11);for(const t of tables.rows){expect(t.rls,t.name).toBe(true);expect(t.policies,t.name).toBeGreaterThan(0);expect(t.write,t.name).toBe(false);}
    const helpers=await db.query<{name:string;callable:boolean}>(`select proname name,has_function_privilege('authenticated',p.oid,'EXECUTE') callable from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (proname like 'apply_command_%' or proname like 'get_snapshot_%' or proname in ('make_payslip','pay_period_json','settle_pay_reservations','prepare_command','finish_command'))`);for(const h of helpers.rows)expect(h.callable,h.name).toBe(false);
    const audits=await db.query<{n:number}>("select count(*)::integer n from public.audit_log where action in ('punishment.validate','payroll.close','payroll.payment','inventory.record','inventory.reverse')");expect(audits.rows[0].n).toBeGreaterThan(10);await db.exec('set role authenticated');await user();
  });
});
