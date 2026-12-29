import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Data } from '../src/types';

let db: PGlite;
const admin = randomUUID(), manager = randomUUID(), stranger = randomUUID();
const sessions = new Map([admin, manager, stranger].map(id => [id, randomUUID()]));
async function user(id = admin) { await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id) })]); }
async function command(type: string, payload: object, id = randomUUID()) {
  await db.exec('savepoint request');
  try { await db.query('select public.apply_command($1,$2::jsonb)', [id, JSON.stringify({ type, payload })]); await db.exec('release savepoint request'); return id; }
  catch (error) { await db.exec('rollback to savepoint request'); await db.exec('release savepoint request'); throw error; }
}
async function snapshot() { return (await db.query<{ result: { data: Data } }>('select public.get_snapshot() result')).rows[0].result.data; }
async function record(id: string) { return (await snapshot()).operations!.find(row => row.id === id)!; }
async function edit(id: string, payload: object) { const operation = await record(id); return command('operation.edit', { id, version: operation.version, reason: 'Correction après vérification', payload }); }
async function remove(id: string) { return command('operation.delete', { id, version: (await record(id)).version, reason: 'Suppression de saisie erronée' }); }
async function employee() { const id = randomUUID(); await command('employee.create', { id, name: 'Serveuse test', phone: '', sponsor: '', hiredOn: '2026-01-01', salary: 30000, restDay: (new Date(`${date}T12:00:00Z`).getUTCDay() + 1) % 7, color: '#dddddd' }); return id; }
async function product() { const id = randomUUID(); await command('product.create', { id, name: `Bière ${id}`, family: 'sobebra', category: 'Locale', pack: 24, cost: 300, price: 500, casePrice: 12000, stock: 240, threshold: 0 }); return id; }
let date: string;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid(),auth.jwt() to anon,authenticated;`);
  const directory = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(directory)).filter(file => file.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(file, directory), 'utf8'));
  for (const id of [admin, manager, stranger]) {
    await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${id}@test.invalid`]);
    await db.query('update public.profiles set role=$2 where id=$1', [id, id === admin ? 'admin' : 'manager']);
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sessions.get(id), id]);
  }
  date = (await db.query<{ date: string }>('select public.local_day()::text date')).rows[0].date;
}, 60000);
beforeEach(async () => { await db.exec('begin'); await user(); });
afterAll(async () => { await db?.close(); });
// Each test rolls back its own writes; the immutable schema is shared.
import { afterEach } from 'vitest';
afterEach(async () => { await db.exec('rollback'); });

describe.sequential('five-hour server correction window', () => {
  it('moves only available reserve to a manager, rejects reuse and restores an annulled transfer', async () => {
    const pid=await product(), entryId=randomUUID();
    const input={id:entryId,date,managerId:manager,note:'Neuf casiers confiés',lines:[{productId:pid,quantity:216}]};
    const request=await command('manager.entrust',input);
    await command('manager.entrust',input,request);
    expect((await snapshot()).products.find(p=>p.id===pid)).toMatchObject({stock:240,reserveStock:24});
    await expect(command('manager.entrust',{...input,id:randomUUID()})).rejects.toThrow('Réserve insuffisante');
    await command('manager.reverse',{id:entryId,reason:'Retour de tous les casiers'});
    expect((await snapshot()).products.find(p=>p.id===pid)).toMatchObject({stock:240,reserveStock:240});
  });

  it('replays reserve counts and transfers atomically and refuses counting by a manager', async () => {
    const pid=await product();
    const count={productId:pid,date,actual:216,note:'Comptage de la réserve'};
    const request=await command('stock.reserve',count);
    const input={id:randomUUID(),date,managerId:manager,note:'Remise totale',lines:[{productId:pid,quantity:216}]};
    const transfer=await command('manager.entrust',input);
    expect((await snapshot()).products.find(p=>p.id===pid)?.reserveStock).toBe(0);
    await expect(edit(request,{...count,actual:200})).rejects.toThrow('Réserve insuffisante');
    expect((await snapshot()).products.find(p=>p.id===pid)?.reserveStock).toBe(0);
    await edit(transfer,{...input,lines:[{productId:pid,quantity:192}]});
    expect((await snapshot()).products.find(p=>p.id===pid)?.reserveStock).toBe(24);
    await remove(transfer);
    expect((await snapshot()).products.find(p=>p.id===pid)?.reserveStock).toBe(216);
    await user(manager);
    await expect(command('stock.reserve',count)).rejects.toThrow('administrateur');
  });

  it('adds deliveries to the reserve and prevents cancelling quantities already transferred', async () => {
    const pid=await product(),receiptId=randomUUID();
    await command('stock.supply',{id:receiptId,productId:pid,date,quantity:24,purchaseAmount:7200,supplier:'Fournisseur',note:'Nouvelle livraison'});
    expect((await snapshot()).products.find(p=>p.id===pid)).toMatchObject({stock:264,reserveStock:264});
    await command('manager.entrust',{id:randomUUID(),date,managerId:manager,note:'Remise de tout le stock',lines:[{productId:pid,quantity:264}]});
    await expect(command('stock.receipt.reverse',{id:receiptId,reason:'Annulation impossible après remise'})).rejects.toThrow('déjà été confiée');
    expect((await snapshot()).products.find(p=>p.id===pid)).toMatchObject({stock:264,reserveStock:0});
  });

  it('replays a closed day and preserves linked debt identities after a receipt edit', async () => {
    const eid = await employee(), pid = await product();
    await command('manager.entrust', { id: randomUUID(), date, managerId: manager, note: 'Stock confié réel', lines: [{ productId: pid, quantity: 100 }] });
    await user(manager);
    const input = { id: randomUUID(), date, employeeId: eid, status: 'worked', cash: 10000, momo: 1000, shortage: 2000, clientCredits: [] };
    const receipt = await command('day.employee', input);
    await command('day.finalize', { id: randomUUID(), date, managerId: manager, other: 0, note: '' });
    const before = await snapshot(), debtId = before.debts[0].id;
    await edit(receipt, { ...input, cash: 9000, shortage: 3000 });
    const after = await snapshot();
    expect(after.sheets.find(sheet => sheet.id === input.id)).toMatchObject({ cash: 9000, shortage: 3000, merchandiseValue: 13000 });
    expect(after.debts.find(debt => debt.id === debtId)).toMatchObject({ amount: 3000, balance: 3000 });
    expect(after.dailyManagerPoints).toMatchObject([{ total: 13000, cash: 9000, shortage: 3000 }]);
    expect(after.closures).toHaveLength(1);
    expect(after.managerLedger.filter(row => row.kind === 'collection')).toMatchObject([{ cashDelta: 9000 }]);
    expect(after.operations!.find(row => row.id === receipt)?.createdAt).toBe(before.operations!.find(row => row.id === receipt)?.createdAt);
    expect(after.operations!.find(row => row.id === receipt)?.revisions).toHaveLength(1);
  });

  it('blocks edits and deletion at the deadline even for an administrator and ignores forged timestamps', async () => {
    const eid = await employee();
    const input = { id: randomUUID(), employeeId: eid, date, kind: 'advance', amount: 1000, note: 'Avance test' };
    const id = await command('debt.create', input);
    await db.query("update public.operation_records set created_at=clock_timestamp()-interval '5 hours' where id=$1", [id]);
    const operation = await record(id);
    await expect(command('operation.edit', { id, version: operation.version, reason: 'Nouvelle saisie', createdAt: new Date().toISOString(), payload: { ...input, amount: 2000 } })).rejects.toThrow('5 heures');
    await expect(remove(id)).rejects.toThrow();
  });

  it('keeps the initial deadline after multiple corrections and rejects stale versions', async () => {
    const eid = await employee();const input = { id: randomUUID(), employeeId: eid, date, kind: 'advance', amount: 1000, note: 'Avance test' };
    const id = await command('debt.create', input), initial = await record(id);
    await edit(id, { ...input, amount: 2000 });
    await expect(command('operation.delete', { id, version: initial.version, reason: 'Ancienne version' })).rejects.toThrow('déjà changé');
  });

  it('updates stock and subsequent inventory, then deletes a delivery atomically', async () => {
    const pid = await product();const input = { id: randomUUID(), productId: pid, date, quantity: 24, purchaseAmount: 7200, supplier: 'Fournisseur', note: 'Livraison test' };
    const id = await command('stock.supply', input);
    await command('inventory.record', { id: randomUUID(), date, kind: 'periodic', note: 'Comptage réel', lines: [{ productId: pid, actual: 240 }] });
    await edit(id, { ...input, quantity: 48, purchaseAmount: 14400 });
    expect((await snapshot()).inventories?.[0].lines[0]).toMatchObject({ supplies: 48, sold: 48 });
    await remove(id);
    const data = await snapshot();
    expect(data.stockReceipts).toHaveLength(0);
    expect(data.products.find(row => row.id === pid)?.stock).toBe(240);
    expect(data.inventories?.[0].lines[0]).toMatchObject({ supplies: 0, sold: 0 });
  });

  it('refuses another managers operation and private helper or direct mutation bypasses', async () => {
    const eid = await employee();await user(manager);
    const id = await command('debt.create', { id: randomUUID(), employeeId: eid, date, kind: 'advance', amount: 1000, note: 'Avance du gérant' });
    await user(stranger);
    await expect(command('operation.delete', { id, version: 1, reason: 'Tentative autre compte' })).rejects.toThrow('rôle');
    await db.exec('set role authenticated');
    const attempt = async (sql: string) => {
      await db.exec('savepoint bypass');
      try { await expect(db.exec(sql)).rejects.toThrow(); }
      finally { await db.exec('rollback to savepoint bypass'); await db.exec('release savepoint bypass'); }
    };
    await attempt('select public.undo_operation(gen_random_uuid(),1)');
    await attempt("insert into public.operation_runtime values(1,txid_current(),null,null,null,null,'rollback',true,0)");
    await db.query("select set_config('comptoir.action','operation.edit',true)");
    await attempt("update public.daily_sheets set cash=0");
    await db.exec('reset role');
  });

  it('rolls back an impossible correction without altering any balance or history', async () => {
    const eid = await employee();const input = { id: randomUUID(), employeeId: eid, date, kind: 'advance', amount: 3000, note: 'Avance test' };
    const id = await command('debt.create', input);
    await command('debt.settle', { id: input.id, date, amount: 2000, method: 'cash', note: 'Remboursement test' });
    const before = await snapshot();
    await expect(edit(id, { ...input, amount: 1000 })).rejects.toThrow('opération liée');
    expect(await snapshot()).toEqual(before);
  });

  it('supports presence changes and deletion without changing their initial clock', async () => {
    const eid=await employee();const input={id:randomUUID(),employeeId:eid,date,status:'absent',cash:0,momo:0,shortage:0,clientCredits:[]};
    const id=await command('day.employee',input);
    const at=(await record(id)).createdAt;
    await edit(id,{...input,status:'worked',cash:1500});
    let data=await snapshot();expect(data.attendance).toMatchObject([{status:'worked'}]);expect(data.sheets).toMatchObject([{cash:1500}]);
    expect((await record(id)).createdAt).toBe(at);
    await remove(id);data=await snapshot();expect(data.attendance).toHaveLength(0);expect(data.sheets).toHaveLength(0);expect(data.managerLedger).toHaveLength(0);
  });


  it('corrige une casse et annule un inventaire imputé avec sa dette dans les 5 h', async () => {
    const pid=await product(),eid=await employee();
    await command('manager.entrust',{id:randomUUID(),date,managerId:manager,note:'Remise inventaire',lines:[{productId:pid,quantity:48}]});
    await user(manager);
    const lossInput={id:randomUUID(),productId:pid,quantity:1,reason:'casse',source:'counter',date,note:''};
    const loss=await command('stock.loss',lossInput);
    let data=await snapshot();
    expect(data.products.find(p=>p.id===pid)).toMatchObject({stock:239,reserveStock:192});
    await edit(loss,{...lossInput,quantity:2});
    data=await snapshot();
    expect(data.products.find(p=>p.id===pid)).toMatchObject({stock:238,reserveStock:192});
    expect(data.managerLedger.filter(e=>e.kind==='loss')).toMatchObject([{merchandiseDelta:-1000}]);
    await user();
    // Théorique Sobebra : 24000 - 1000 = 23000 ; compté 22000, manquant 1000.
    const invInput={id:randomUUID(),managerId:manager,date,actual:22000,chargeShortage:true,actualSobebra:22000,actualOther:0,employeeId:eid,note:'Inventaire à corriger'};
    const inv=await command('manager.inventory',invInput);
    data=await snapshot();
    expect(data.debts.filter(d=>d.managerInventoryId===invInput.id)).toMatchObject([{balance:1000,employeeId:eid}]);
    await remove(inv);
    data=await snapshot();
    expect(data.debts.filter(d=>d.managerInventoryId===invInput.id)).toHaveLength(0);
    expect(data.managerInventories.filter(i=>i.id===invInput.id)).toHaveLength(0);
    expect(data.managerLedger.filter(e=>e.kind==='inventory_adjustment')).toHaveLength(0);
    expect((await record(inv)).deleted).toBe(true);
  });

  it('recalculates entrusted merchandise, family allocation, daily split, value inventory and deposit', async () => {
    const eid=await employee(),pid=await product(),stockId=randomUUID();
    const entrusted={id:stockId,date,managerId:manager,note:'Marchandise confiée',lines:[{productId:pid,quantity:100}]};
    const stock=await command('manager.entrust',entrusted);
    await edit(stock,{...entrusted,lines:[{productId:pid,quantity:120}]});
    await user(manager);
    await command('day.employee',{id:randomUUID(),date,employeeId:eid,status:'worked',cash:5000,momo:0,shortage:0,clientCredits:[]});
    const splitInput={id:randomUUID(),date,managerId:manager,other:0,note:'Point initial'};
    const split=await command('day.finalize',splitInput);
    const depositInput={id:randomUUID(),date,managerId:manager,amount:1000,method:'cash',note:'Remise au promoteur'};
    const deposit=await command('manager.deposit',depositInput);
    const countInput={id:randomUUID(),date,managerId:manager,actual:55000,note:'Comptage en valeur'};
    const count=await command('manager.inventory',countInput);
    await edit(deposit,{...depositInput,amount:2000});await edit(count,{...countInput,actual:54500});
    const data=await snapshot();expect(data.managerLedger.filter(row=>row.kind==='entrust')).toMatchObject([{merchandiseDelta:60000}]);
    expect(data.managerLedger.filter(row=>row.kind==='deposit')).toMatchObject([{cashDelta:-2000}]);
    expect(data.managerInventories).toMatchObject([{expected:55000,actual:54500,gap:-500}]);
    await edit(split,{...splitInput,note:'Point vérifié'});expect((await snapshot()).dailyManagerPoints).toMatchObject([{note:'Point vérifié'}]);
    await remove(deposit);expect((await snapshot()).managerLedger.filter(row=>row.kind==='deposit')).toHaveLength(0);
  });

  it('corrects an unpaid absence, a validated fine, payroll bonus and payment and keeps the old bulletins', async () => {
    const eid=await employee();
    const absenceInput={id:randomUUID(),employeeId:eid,startsOn:'2026-01-01',endsOn:'2026-01-01',reason:'Absence réelle'};
    const absence=await command('absence.create',absenceInput);
    const fineInput={id:randomUUID(),employeeId:eid,date:'2026-01-10',month:'2026-01',kind:'fine',amount:2000,reason:'Retard constaté'};
    const fine=await command('punishment.propose',fineInput);await command('punishment.validate',{id:fineInput.id});
    const period=randomUUID();await command('payroll.open',{id:period,employeeId:eid,month:'2026-01'});
    const closing=await command('payroll.close',{id:period,bonus:0});
    const paymentInput={id:randomUUID(),periodId:period,date:'2026-02-05',amount:5000,method:'cash'};
    const payment=await command('payroll.payment',paymentInput);
    const originalSlips=(await snapshot()).payslips;
    await edit(absence,{...absenceInput,endsOn:'2026-01-02'});
    await edit(fine,{...fineInput,amount:1000});
    await edit(closing,{id:period,bonus:500});
    await edit(payment,{...paymentInput,amount:6000});
    const data=await snapshot();expect(data.payPeriods?.find(row=>row.id===period)).toMatchObject({base:28000,bonus:500,deductions:1000,net:27500});
    expect(data.salaryPayments).toMatchObject([{amount:6000}]);
    expect(data.payslipArchives?.some(slip=>JSON.stringify(slip.snapshot)===JSON.stringify(originalSlips![0].snapshot))).toBe(true);
    await remove(payment);expect((await snapshot()).salaryPayments).toHaveLength(0);
  });

  it('keeps ordinary creation idempotent after edits and honors the original receipts',async()=>{
    const eid=await employee();const input={id:randomUUID(),employeeId:eid,date,kind:'advance',amount:1000,note:'Avance réelle'};
    const id=await command('debt.create',input);await edit(id,{...input,amount:2000});
    const before=await snapshot();await command('debt.create',input,id);expect(await snapshot()).toEqual(before);
    await remove(id);await command('debt.create',input,id);expect((await snapshot()).debts).toHaveLength(0);
  });

  it('reclassifies legacy unallocated stock without changing its total and can remove the classification',async()=>{
    const ledger=randomUUID();
    await db.exec('alter table public.manager_ledger disable trigger classify_manager_ledger_family');
    await db.query("insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,note,created_by) values($1,$2,$3,'entrust',10000,0,0,'Stock historique non classé',$4)",[ledger,manager,date,admin]);
    await db.exec('alter table public.manager_ledger enable trigger classify_manager_ledger_family');
    const input={id:randomUUID(),managerId:manager,date,expected:10000,sobebra:6000,other:4000,note:'Classement initial'};
    const id=await command('manager.allocate',input);await edit(id,{...input,sobebra:7000,other:3000});
    expect((await snapshot()).managerLedger.find(row=>row.kind==='family_allocation')).toMatchObject({sobebraDelta:7000,otherDelta:3000,merchandiseDelta:0});
    await remove(id);expect((await snapshot()).managerLedger).toHaveLength(1);
  });

  it('corrects repeated takes, daily collections and inventory entries through the same journal',async()=>{
    await db.exec('update public.bar_settings set daily_receipt_starts_on=public.local_day()+1 where id=1');
    const eid=await employee(),pid=await product();
    await command('manager.entrust',{id:randomUUID(),managerId:admin,date,note:'Marchandise confiée',lines:[{productId:pid,quantity:100}]});
    const input={id:randomUUID(),date,employeeId:eid,merchandiseValue:1000,sobebraValue:1000,otherValue:0};
    const take=await command('sheet.issue',input);
    const collection={date,note:'Point du gérant',collections:[{employeeId:eid,managerId:admin,cash:900,momo:100,expense:0,expenseNote:'',clientCredits:[]}],attendance:[{employeeId:eid,status:'worked'}]};
    const point=await command('day.close',collection);
    await edit(take,{...input,merchandiseValue:1500,sobebraValue:1500});
    expect((await snapshot()).debts).toMatchObject([{amount:500}]);
    await edit(point,{...collection,collections:[{...collection.collections[0],cash:1000}]});
    expect((await snapshot()).debts).toMatchObject([{amount:400}]);
    const inventoryInput={id:randomUUID(),date,kind:'periodic',note:'Comptage physique',lines:[{productId:pid,actual:230}]};
    const inventory=await command('inventory.record',inventoryInput);await edit(inventory,{...inventoryInput,lines:[{productId:pid,actual:220}]});
    expect((await snapshot()).products.find(row=>row.id===pid)?.stock).toBe(220);
    await remove(inventory);expect((await snapshot()).products.find(row=>row.id===pid)?.stock).toBe(240);
  });

  it('allows an administrator to delete a validated fine while a manager cannot change its approved amount',async()=>{
    const eid=await employee();await user(manager);
    const input={id:randomUUID(),employeeId:eid,date,month:date.slice(0,7),kind:'fine',amount:2000,reason:'Retard constaté'};
    const id=await command('punishment.propose',input);await user();await command('punishment.validate',{id:input.id});
    await user(manager);await expect(edit(id,{...input,amount:10000})).rejects.toThrow('administrateur');
    await user();await remove(id);const data=await snapshot();expect(data.punishments).toHaveLength(0);expect(data.debts).toHaveLength(0);
  });
});
