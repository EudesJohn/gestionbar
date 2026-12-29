import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { emptyData } from '../src/lib/seed';
import { applyCommand, declaredProductSales, managerFamilyBalance } from '../src/lib/domain';
import { consignedQuantity, consignmentPool, consignmentsForDay, withdrawalMention } from '../src/lib/consignments';
import { theoreticalValues, managerTheoretical } from '../src/lib/inventory-cycle';
import { inventoryPreview } from '../src/lib/business';
import { stockBreakdown } from '../src/lib/stock-display';
import { shiftDate, today } from '../src/lib/format';
import type { Data, Profile } from '../src/types';

const admin: Profile = { id: randomUUID(), name: 'Admin', role: 'admin' };
const manager: Profile = { id: randomUUID(), name: 'Gérant', role: 'manager' };
const day = today();

function fixture(): Data {
  const data = emptyData();
  Object.assign(data, { featureVersion: 4, reserveVersion: 1, lossVersion: 1, inventoryCycleVersion: 1,
    consignmentVersion: 1, consignments: [],
    dailyReceiptVersion: 1, dailyReceiptStartsOn: shiftDate(day, -30), dailyControlVersion: 1,
    attendanceStartsOn: day, attendance: [], dailyManagerPoints: [], inventories: [], inventoryBaselines: [] });
  data.products.push(
    { id: 'castel', name: 'Castel', category: 'Locale', family: 'sobebra', pack: 24, casePrice: 12000, price: 600, priceQuantity: 1, cost: 400, threshold: 24, stock: 0, reserveStock: 0, stockUnit: 'bottle' },
    { id: 'voddy', name: 'Voddy', category: 'Autre', family: 'other', pack: 1, price: 1000, priceQuantity: 1, cost: 600, threshold: 10, stock: 0, reserveStock: 0, stockUnit: 'bottle' });
  const rest = (new Date(`${day}T12:00:00Z`).getUTCDay() + 1) % 7;
  data.employees.push(
    { id: 'serveuse', name: 'Afi', salary: 30000, phone: '', sponsor: '', hiredOn: shiftDate(day, -90), color: '#ddd', status: 'active', restDay: rest },
    { id: 'serveuse-2', name: 'Mawulé', salary: 30000, phone: '', sponsor: '', hiredOn: shiftDate(day, -90), color: '#ddd', status: 'active', restDay: rest });
  return data;
}
const supply = (data: Data, productId: string, quantity: number) =>
  applyCommand(data, { type: 'stock.supply', payload: { id: randomUUID(), productId, quantity, date: day, note: 'Fournisseur', supplier: 'Fournisseur' } }, admin);
const entrust = (data: Data, lines: { productId: string; quantity: number }[]) =>
  applyCommand(data, { type: 'manager.entrust', payload: { id: randomUUID(), managerId: manager.id, date: day, lines, note: 'Remise comptoir' } }, admin);
function stocked(): Data {
  let data = supply(fixture(), 'castel', 72);
  data = supply(data, 'voddy', 20);
  return entrust(data, [{ productId: 'castel', quantity: 48 }, { productId: 'voddy', quantity: 10 }]);
}
const create = (data: Data, changes: Record<string, unknown> = {}, actor: Profile = manager) =>
  applyCommand(data, { type: 'consignment.create', payload: {
    id: randomUUID(), productId: 'castel', quantity: 6, clientName: 'M. Koffi',
    employeeId: 'serveuse', date: day, paid: true, ...changes } as never }, actor);
const pointAndFinalize = (data: Data, cash: number, other = 0) => {
  let next = applyCommand(data, { type: 'day.employee', payload: { id: randomUUID(), date: day, employeeId: 'serveuse', status: 'worked', cash, momo: 0, shortage: 0, clientCredits: [] } }, manager);
  next = applyCommand(next, { type: 'day.employee', payload: { id: randomUUID(), date: day, employeeId: 'serveuse-2', status: 'absent', cash: 0, momo: 0, shortage: 0, clientCredits: [] } }, manager);
  return applyCommand(next, { type: 'day.finalize', payload: { id: randomUUID(), date: day, managerId: manager.id, other, note: 'Point' } }, manager);
};

describe('boissons consignées déjà payées', () => {
  it('mises de côté : stock total inchangé, disponible réduit, responsabilité sortie sans cash, pas une vente', () => {
    const before = stocked();
    const balanceBefore = managerFamilyBalance(before, manager.id);
    const data = create(before);
    const castel = data.products[0];
    expect(castel).toMatchObject({ stock: 72, reserveStock: 24 });
    expect(consignedQuantity(data, 'castel')).toBe(6);
    expect(stockBreakdown(castel, 1, consignedQuantity(data, 'castel')))
      .toMatchObject({ available: 24, counter: 48, consigned: 6, counterAvailable: 42, total: 72 });
    expect(data.consignments).toMatchObject([{ clientName: 'M. Koffi', employeeId: 'serveuse', paid: true,
      amount: 3600, family: 'sobebra', status: 'pending' }]);
    expect(data.managerLedger.filter(e => e.kind === 'consignment'))
      .toMatchObject([{ merchandiseDelta: -3600, sobebraDelta: -3600, otherDelta: 0, cashDelta: 0, momoDelta: 0, employeeDebt: 0 }]);
    expect(managerFamilyBalance(data, manager.id).merchandise).toBe(balanceBefore.merchandise - 3600);
    expect(data.debts).toHaveLength(0);
    expect(data.movements.filter(m => m.type === 'consignment')).toHaveLength(0);
    expect(declaredProductSales(data, day, day).find(l => l.productId === 'castel')?.sold ?? 0).toBe(0);
  });

  it('argent dans le point du jour : la validation ne déduit pas la valeur deux fois', () => {
    const stockedData = stocked();
    const balanceBefore = managerFamilyBalance(stockedData, manager.id).merchandise;
    let data = create(stockedData); // 3 600 payés, dans le cash d'Afi
    data = pointAndFinalize(data, 3600);
    expect(data.dailyManagerPoints).toMatchObject([{ cash: 3600, total: 3600 }]);
    // Une seule sortie de responsabilité au total, pas 7 200.
    expect(managerFamilyBalance(data, manager.id).merchandise).toBe(balanceBefore - 3600);
    expect(data.managerLedger.filter(e => e.kind === 'sales')).toHaveLength(0);
    expect(data.managerLedger.filter(e => e.kind === 'consignment')).toHaveLength(1);
    expect(data.debts).toHaveLength(0);
  });

  it('ventes ordinaires + consignée payée le même jour : déduction nette exacte', () => {
    const stockedData = stocked();
    const balanceBefore = managerFamilyBalance(stockedData, manager.id).merchandise;
    let data = create(stockedData); // 3 600 consignés payés
    data = pointAndFinalize(data, 10000); // dont 6 400 de ventes ordinaires
    expect(managerFamilyBalance(data, manager.id).merchandise).toBe(balanceBefore - 10000);
    expect(data.managerLedger.filter(e => e.kind === 'sales'))
      .toMatchObject([{ merchandiseDelta: -6400, sobebraDelta: -6400 }]);
  });

  it('retrait avec une autre serveuse : mention, stock baisse, aucun argent, double retrait refusé', () => {
    let data = create(stocked());
    const id = data.consignments![0].id;
    const ledgerBefore = data.managerLedger.length;
    data = applyCommand(data, { type: 'consignment.withdraw', payload: { id, employeeId: 'serveuse-2', date: day } }, manager);
    const consignment = data.consignments![0];
    expect(consignment).toMatchObject({ status: 'withdrawn', withdrawnOn: day, withdrawnByEmployeeId: 'serveuse-2' });
    expect(withdrawalMention(consignment, data.employees)).toContain('par l’intéressé, servie par Mawulé');
    expect(data.products[0]).toMatchObject({ stock: 66, reserveStock: 24 });
    expect(consignedQuantity(data, 'castel')).toBe(0);
    expect(data.managerLedger).toHaveLength(ledgerBefore);
    expect(data.movements.filter(m => m.type === 'consignment'))
      .toMatchObject([{ quantity: -6, consignmentId: id, saleAmount: 3600 }]);
    expect(() => applyCommand(data, { type: 'consignment.withdraw', payload: { id, employeeId: 'serveuse', date: day } }, manager))
      .toThrow(/déjà été retirées.*servie par Mawulé.*second retrait est impossible/);
  });
});

describe('boissons consignées à payer', () => {
  it('responsabilité inchangée à la consignation, retrait payé déclaré dans le point du retrait', () => {
    const stockedData = stocked();
    const balanceBefore = managerFamilyBalance(stockedData, manager.id).merchandise;
    let data = create(stockedData, { paid: false, quantity: 4 }); // 2 400 dus
    expect(managerFamilyBalance(data, manager.id).merchandise).toBe(balanceBefore);
    expect(data.managerLedger.filter(e => e.kind === 'consignment')).toHaveLength(0);
    const id = data.consignments![0].id;
    data = applyCommand(data, { type: 'consignment.withdraw', payload: { id, employeeId: 'serveuse-2', date: day } }, manager);
    expect(data.products[0].stock).toBe(68);
    expect(managerFamilyBalance(data, manager.id).merchandise).toBe(balanceBefore - 2400);
    expect(data.managerLedger.filter(e => e.kind === 'consignment'))
      .toMatchObject([{ merchandiseDelta: -2400, cashDelta: 0, employeeDebt: 0 }]);
    data = pointAndFinalize(data, 2400);
    expect(managerFamilyBalance(data, manager.id).merchandise).toBe(balanceBefore - 2400);
    expect(data.managerLedger.filter(e => e.kind === 'sales')).toHaveLength(0);
  });

  it('annulation en attente à payer : bouteilles rendues, aucun argent ; payée non annulable', () => {
    let data = create(stocked(), { paid: false });
    const id = data.consignments![0].id;
    data = applyCommand(data, { type: 'consignment.cancel', payload: { id, date: day, reason: 'Client reparti avec ses bouteilles' } }, manager);
    expect(data.consignments![0].status).toBe('cancelled');
    expect(consignedQuantity(data, 'castel')).toBe(0);
    expect(data.products[0].stock).toBe(72);
    expect(() => applyCommand(data, { type: 'consignment.withdraw', payload: { id, employeeId: 'serveuse', date: day } }, manager))
      .toThrow('a été annulée');
    const paid = create(stocked());
    expect(() => applyCommand(paid, { type: 'consignment.cancel', payload: { id: paid.consignments![0].id, date: day, reason: 'Erreur de saisie' } }, manager))
      .toThrow('déjà payée');
  });
});

describe('limites et point de la journée', () => {
  it('quantité bornée par le comptoir disponible, hors réserve et hors déjà consignées', () => {
    const data = stocked(); // comptoir 48, réserve 24
    expect(() => create(data, { quantity: 49 })).toThrow('stock du comptoir disponible');
    const after = create(data, { quantity: 42 });
    expect(() => create(after, { quantity: 7, clientName: 'Autre client' })).toThrow('stock du comptoir disponible');
    expect(() => create(data, { clientName: ' ' })).toThrow('nom du client');
    const old = stocked(); delete old.consignmentVersion;
    expect(() => create(old)).toThrow('Actualisez l’application ou reconnectez-vous pour continuer.');
  });

  it('historique du jour et en attente toutes dates', () => {
    let data = create(stocked(), { date: shiftDate(day, -2), paid: false, clientName: 'Client ancien' });
    data = create(data, { clientName: 'Client du jour' });
    const withdrawnId = data.consignments![1].id;
    data = applyCommand(data, { type: 'consignment.withdraw', payload: { id: withdrawnId, employeeId: 'serveuse-2', date: day } }, manager);
    const view = consignmentsForDay(data, day, manager.id);
    expect(view.created.map(c => c.clientName)).toEqual(['Client du jour']);
    expect(view.withdrawn.map(c => c.clientName)).toEqual(['Client du jour']);
    expect(view.pending.map(c => c.clientName)).toEqual(['Client ancien']);
  });

  it('point déjà enregistré ou validé : argent consigné refusé proprement', () => {
    let data = stocked();
    data = applyCommand(data, { type: 'day.employee', payload: { id: randomUUID(), date: day, employeeId: 'serveuse', status: 'worked', cash: 0, momo: 0, shortage: 0, clientCredits: [] } }, manager);
    expect(() => create(data)).toThrow('point de cette serveuse est déjà enregistré');
    expect(create(data, { paid: false }).consignments).toHaveLength(1);
  });
});

describe('inventaire sans manquant fictif', () => {
  it('consignées présentes identifiées, retrait exclu du vendu déduit', () => {
    let data = supply(fixture(), 'castel', 96);
    data = applyCommand(data, { type: 'inventory.record', payload: { id: randomUUID(), date: day, kind: 'initial', note: 'Départ', lines: [{ productId: 'castel', actual: 96 }] } }, admin);
    data = entrust(data, [{ productId: 'castel', quantity: 48 }]);
    data = create(data, { quantity: 6 }); // payées, présentes
    data = create(data, { quantity: 4, paid: false, clientName: 'Mme Dossou' }); // à payer, présentes
    const pool = consignmentPool(data, manager.id);
    expect(pool.paid).toMatchObject({ sobebra: 3600, total: 3600 });
    expect(pool.unpaid).toMatchObject({ sobebra: 2400, total: 2400 });
    // Théorique gérant : payées dehors, à payer dedans.
    expect(managerTheoretical(data, manager.id).sobebra).toBe(24000 - 3600);
    expect(theoreticalValues(data)).toMatchObject({ consignedPaidQuantity: 6, consignedUnpaidQuantity: 4 });
    const paidId = data.consignments![0].id;
    data = applyCommand(data, { type: 'consignment.withdraw', payload: { id: paidId, employeeId: 'serveuse', date: day } }, manager);
    // Compté physique réel : 96 − 6 retirées = 90, dont 4 consignées présentes.
    const preview = inventoryPreview(data, data.products[0], 90);
    expect(preview).toMatchObject({ consignmentWithdrawals: 6, consigned: 4, sold: 0, gap: 0 });
    data = applyCommand(data, { type: 'inventory.record', payload: { id: randomUUID(), date: day, kind: 'periodic', note: 'Comptage', lines: [{ productId: 'castel', actual: 90 }] } }, admin);
    expect(data.inventories.at(-1)?.lines[0]).toMatchObject({ consignmentWithdrawals: 6, consigned: 4, sold: 0, gap: 0 });
    expect(data.debts).toHaveLength(0);
  });
});

describe('boissons consignées en PostgreSQL (migration 028)', () => {
  it('payée et à payer, point sans double compte, retrait, inventaire, accès direct refusé, correction 5 h', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const { readFile, readdir } = await import('node:fs/promises');
    const db = new PGlite();
    const sqlAdmin = randomUUID(), sqlManager = randomUUID();
    const sessions = new Map<string, string>();
    const asUser = (id: string) => db.query(
      "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id) })]);
    const command = (type: string, payload: object, id = randomUUID()) =>
      db.query('select public.apply_command($1,$2::jsonb)', [id, JSON.stringify({ type, payload })]);
    const snapshot = async () => (await db.query<{ result: { data: Data } }>(
      'select public.get_snapshot() result')).rows[0].result.data;
    try {
      await db.exec(`create role anon;create role authenticated;create schema auth;
        create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
        create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
        create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
        create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
        grant usage on schema auth,public to anon,authenticated;grant execute on function auth.uid(),auth.jwt() to anon,authenticated;`);
      const migrations = new URL('../supabase/migrations/', import.meta.url);
      for (const file of (await readdir(migrations)).filter(f => f.endsWith('.sql')).sort())
        await db.exec(await readFile(new URL(file, migrations), 'utf8'));
      // Idempotence : la migration 028 se réexécute sans erreur, puis la 029
      // (qui l'enveloppe) est réappliquée pour restaurer la chaîne complète.
      await db.exec(await readFile(new URL('202612290028_consignments.sql', migrations), 'utf8'));
      await db.exec(await readFile(new URL('202612290029_approvals.sql', migrations), 'utf8'));
      for (const [id, role] of [[sqlAdmin, 'admin'], [sqlManager, 'manager']] as const) {
        await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${role}@test.invalid`]);
        await db.query('update public.profiles set role=$2 where id=$1', [id, role]);
        const sid = randomUUID(); sessions.set(id, sid);
        await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sid, id]);
      }
      await db.exec('update public.bar_settings set attendance_starts_on=public.local_day()-30,daily_receipt_starts_on=public.local_day()-30 where id=1');
      await db.exec('set role authenticated'); await asUser(sqlAdmin);
      const pid = randomUUID(), afi = randomUUID(), mawule = randomUUID();
      const rest = [1, 2, 3, 4, 5, 6].find(d => d !== new Date(`${day}T12:00:00Z`).getUTCDay())!;
      await command('product.create', { id: pid, name: 'Castel consigné', family: 'sobebra', category: 'Locale',
        pack: 24, cost: 400, price: 600, casePrice: 12000, stock: 72, threshold: 24 });
      for (const [id, name] of [[afi, 'Afi'], [mawule, 'Mawulé']] as const)
        await command('employee.create', { id, name, phone: '', sponsor: '', hiredOn: shiftDate(day, -90),
          salary: 30000, color: '#dddddd', restDay: rest });
      await command('inventory.record', { id: randomUUID(), date: day, kind: 'initial', note: 'Départ',
        lines: [{ productId: pid, actual: 72 }] });
      await command('manager.entrust', { id: randomUUID(), managerId: sqlManager, date: day,
        note: 'Remise comptoir', lines: [{ productId: pid, quantity: 48 }] });
      let data = await snapshot();
      expect(data.consignmentVersion).toBe(1);
      expect(data.consignments).toEqual([]);

      await asUser(sqlManager);
      // À payer : 4 bouteilles, responsabilité inchangée, retrait payé par Mawulé.
      const unpaidId = randomUUID();
      await command('consignment.create', { id: unpaidId, productId: pid, quantity: 4,
        clientName: 'Mme Dossou', employeeId: afi, date: day, paid: false });
      data = await snapshot();
      expect(data.products.find(p => p.id === pid)).toMatchObject({ stock: 72, reserveStock: 24 });
      expect(data.managerLedger.filter(e => e.kind === 'consignment')).toHaveLength(0);
      // Retrait après approbation de l'administrateur (migration 029).
      await expect(command('consignment.withdraw', { id: unpaidId, employeeId: mawule, date: day }))
        .rejects.toThrow('en attente d’approbation');
      await asUser(sqlAdmin);
      await command('consignment.decide', { id: unpaidId, decision: 'approved' });
      await asUser(sqlManager);
      await command('consignment.withdraw', { id: unpaidId, employeeId: mawule, date: day });
      // Déjà payée : 6 bouteilles, rejeu du même envoi sans doublon.
      const paidId = randomUUID(), paidRequest = randomUUID();
      const paidPayload = { id: paidId, productId: pid, quantity: 6, clientName: 'M. Koffi',
        employeeId: afi, date: day, paid: true };
      await command('consignment.create', paidPayload, paidRequest);
      await command('consignment.create', paidPayload, paidRequest);
      data = await snapshot();
      expect(data.consignments).toHaveLength(2);
      expect(data.products.find(p => p.id === pid)?.stock).toBe(68);
      expect(data.managerLedger.filter(e => e.kind === 'consignment'))
        .toMatchObject([{ merchandiseDelta: -2400 }, { merchandiseDelta: -3600 }]);
      // Quantité bornée par le comptoir disponible (48 − 4 − 6 = 38).
      await expect(command('consignment.create', { id: randomUUID(), productId: pid, quantity: 39,
        clientName: 'Trop grand', employeeId: afi, date: day, paid: false }))
        .rejects.toThrow('stock du comptoir disponible');
      // Retrait de la payée par l'autre serveuse, puis double retrait refusé.
      await asUser(sqlAdmin);
      await command('consignment.decide', { id: paidId, decision: 'approved' });
      await asUser(sqlManager);
      await command('consignment.withdraw', { id: paidId, employeeId: mawule, date: day });
      await expect(command('consignment.withdraw', { id: paidId, employeeId: afi, date: day }))
        .rejects.toThrow(/déjà été retirées.*Mawulé.*second retrait est impossible/);
      data = await snapshot();
      expect(data.products.find(p => p.id === pid)?.stock).toBe(62);
      expect(data.consignments?.find(c => c.id === paidId))
        .toMatchObject({ status: 'withdrawn', withdrawnByEmployeeId: mawule, paid: true, amount: 3600 });
      expect(data.movements.filter(m => m.type === 'consignment')).toHaveLength(2);
      // Consignation encore en attente pendant l'inventaire qui suit.
      const pendingId = randomUUID(), pendingRequest = randomUUID();
      await command('consignment.create', { id: pendingId, productId: pid, quantity: 2,
        clientName: 'Client en attente', employeeId: afi, date: day, paid: false }, pendingRequest);
      // Point du jour : 2 400 + 3 600 dans le cash d'Afi, validation sans double compte.
      await command('day.employee', { id: randomUUID(), date: day, employeeId: afi, status: 'worked',
        cash: 6000, momo: 0, shortage: 0, clientCredits: [] });
      await command('day.employee', { id: randomUUID(), date: day, employeeId: mawule, status: 'absent',
        cash: 0, momo: 0, shortage: 0, clientCredits: [] });
      await command('day.finalize', { id: randomUUID(), date: day, managerId: sqlManager, other: 0, note: 'Point' });
      data = await snapshot();
      expect(data.dailyManagerPoints).toMatchObject([{ cash: 6000, total: 6000 }]);
      expect(data.managerLedger.filter(e => e.kind === 'sales')).toHaveLength(0);
      expect(data.debts).toHaveLength(0);
      await asUser(sqlAdmin);
      await command('inventory.record', { id: randomUUID(), date: day, kind: 'periodic', note: 'Comptage',
        lines: [{ productId: pid, actual: 62 }] });
      data = await snapshot();
      expect(data.inventories?.at(-1)?.lines[0])
        .toMatchObject({ consignmentWithdrawals: 10, consigned: 2, sold: 0, gap: 0 });
      // Correction 5 h : suppression de la consignation en attente par son auteur.
      await asUser(sqlManager);
      const operation = data.operations?.find(o => o.id === pendingRequest);
      expect(operation).toBeTruthy();
      await command('operation.delete', { id: pendingRequest, version: operation!.version,
        reason: 'Consignation saisie par erreur' });
      data = await snapshot();
      expect(data.consignments?.some(c => c.id === pendingId)).toBe(false);
      // Accès direct refusé : table et fonctions internes.
      await expect(db.query('select * from public.consignments')).rejects.toThrow(/permission denied/);
      await expect(db.query('select public.apply_command_pre_021($1,$2::jsonb)',
        [randomUUID(), JSON.stringify({ type: 'consignment.create', payload: {} })]))
        .rejects.toThrow(/permission denied/);
    } finally {
      await db.close();
    }
  }, 120000);
});
