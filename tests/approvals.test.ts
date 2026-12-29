import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { emptyData } from '../src/lib/seed';
import { applyCommand, managerFamilyBalance } from '../src/lib/domain';
import { approvalOf, pendingApprovalCount, pendingConsignmentApprovals, pendingLossApprovals } from '../src/lib/approvals';
import { consignedQuantity, consignmentDeclaredValue } from '../src/lib/consignments';
import { allLossesInRange, lossesInRange, lossTotals } from '../src/lib/stock-display';
import { inventoryPreview } from '../src/lib/business';
import { reportAggregates } from '../src/lib/reports';
import { recap } from '../src/lib/exports';
import { shiftDate, today } from '../src/lib/format';
import type { Data, Profile } from '../src/types';

const admin: Profile = { id: randomUUID(), name: 'Admin', role: 'admin' };
const manager: Profile = { id: randomUUID(), name: 'Gérant', role: 'manager' };
const day = today();

function fixture(): Data {
  const data = emptyData();
  Object.assign(data, { featureVersion: 4, reserveVersion: 1, lossVersion: 1, inventoryCycleVersion: 1,
    consignmentVersion: 1, approvalVersion: 1, consignments: [],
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
function stocked(): Data {
  let data = supply(fixture(), 'castel', 72);
  data = supply(data, 'voddy', 20);
  return applyCommand(data, { type: 'manager.entrust', payload: { id: randomUUID(), managerId: manager.id, date: day,
    lines: [{ productId: 'castel', quantity: 48 }, { productId: 'voddy', quantity: 10 }], note: 'Remise comptoir' } }, admin);
}
const loss = (data: Data, changes: Record<string, unknown> = {}, actor: Profile = manager) =>
  applyCommand(data, { type: 'stock.loss', payload: { id: randomUUID(), productId: 'castel', quantity: 6,
    reason: 'fuite', source: 'counter', date: day, note: '', ...changes } as never }, actor);
const consign = (data: Data, changes: Record<string, unknown> = {}, actor: Profile = manager) =>
  applyCommand(data, { type: 'consignment.create', payload: { id: randomUUID(), productId: 'castel', quantity: 6,
    clientName: 'M. Koffi', employeeId: 'serveuse', date: day, paid: true, ...changes } as never }, actor);
const decideLoss = (data: Data, id: string, decision: 'approved' | 'rejected', reason?: string, actor: Profile = admin) =>
  applyCommand(data, { type: 'stock.loss.decide', payload: { id, decision, reason } }, actor);
const decideConsignment = (data: Data, id: string, decision: 'approved' | 'rejected', reason?: string, actor: Profile = admin) =>
  applyCommand(data, { type: 'consignment.decide', payload: { id, decision, reason } }, actor);
const pointAndFinalize = (data: Data, cash: number, other = 0) => {
  let next = applyCommand(data, { type: 'day.employee', payload: { id: randomUUID(), date: day, employeeId: 'serveuse', status: 'worked', cash, momo: 0, shortage: 0, clientCredits: [] } }, manager);
  next = applyCommand(next, { type: 'day.employee', payload: { id: randomUUID(), date: day, employeeId: 'serveuse-2', status: 'absent', cash: 0, momo: 0, shortage: 0, clientCredits: [] } }, manager);
  return applyCommand(next, { type: 'day.finalize', payload: { id: randomUUID(), date: day, managerId: manager.id, other, note: 'Point' } }, manager);
};
const balance = (data: Data) => managerFamilyBalance(data, manager.id).merchandise;

describe('approbation administrateur — fuite approuvée, consignation rejetée', () => {
  it('effets provisoires immédiats, retrait bloqué, approbation sans double effet, rejet annule tout', () => {
    const before = stocked();
    const balanceBefore = balance(before); // Castel 48 = 24 000, Voddy 10 = 10 000
    let data = loss(before); // fuite comptoir 6 Castel = 3 600
    data = consign(data); // consignée payée 6 Castel = 3 600
    const lossId = data.movements.find(m => m.type === 'loss')!.id;
    const consignmentId = data.consignments![0].id;
    // En attente, mais stock, responsabilité et argent déjà à jour.
    expect(pendingLossApprovals(data).map(m => m.id)).toEqual([lossId]);
    expect(pendingConsignmentApprovals(data).map(c => c.id)).toEqual([consignmentId]);
    expect(pendingApprovalCount(data, manager.id)).toBe(2);
    expect(data.products[0]).toMatchObject({ stock: 66, reserveStock: 24 });
    expect(consignedQuantity(data, 'castel')).toBe(6);
    expect(balance(data)).toBe(balanceBefore - 7200);
    expect(consignmentDeclaredValue(data, manager.id, day).total).toBe(3600);
    expect(recap(data, [], day)).toContain('en attente d’approbation');
    // Retrait bloqué tant que l'administrateur n'a pas approuvé.
    expect(() => applyCommand(data, { type: 'consignment.withdraw',
      payload: { id: consignmentId, employeeId: 'serveuse', date: day } }, manager))
      .toThrow('en attente d’approbation de l’administrateur');
    // Décision par le gérant et rejet sans motif refusés.
    expect(() => decideLoss(data, lossId, 'approved', undefined, manager)).toThrow('Seul l’administrateur');
    expect(() => decideConsignment(data, consignmentId, 'rejected', '  ')).toThrow('motif du rejet');
    expect(() => decideLoss(data, lossId, 'rejected')).toThrow('motif du rejet');
    // Approbation de la fuite : statut seul, aucun double effet.
    data = decideLoss(data, lossId, 'approved');
    expect(data.movements.find(m => m.id === lossId))
      .toMatchObject({ approvalStatus: 'approved', decidedBy: admin.id });
    expect(data.products[0].stock).toBe(66);
    expect(balance(data)).toBe(balanceBefore - 7200);
    expect(lossTotals(lossesInRange(data, day, day))).toMatchObject({ quantity: 6, saleAmount: 3600, count: 1 });
    expect(() => decideLoss(data, lossId, 'approved')).toThrow('déjà approuvée');
    // Rejet de la consignation payée : annulée, écriture inverse, point libéré.
    data = decideConsignment(data, consignmentId, 'rejected', 'Bouteilles non retrouvées au comptoir');
    expect(data.consignments![0]).toMatchObject({ status: 'cancelled', approvalStatus: 'rejected',
      decidedBy: admin.id, decisionReason: 'Bouteilles non retrouvées au comptoir',
      cancellationReason: 'Bouteilles non retrouvées au comptoir' });
    expect(consignedQuantity(data, 'castel')).toBe(0);
    expect(data.products[0].stock).toBe(66); // physique inchangé : retour au disponible
    expect(balance(data)).toBe(balanceBefore - 3600); // seule la fuite approuvée reste sortie
    expect(consignmentDeclaredValue(data, manager.id, day).total).toBe(0);
    expect(data.managerLedger.filter(e => e.kind === 'consignment').map(e => e.merchandiseDelta))
      .toEqual([-3600, 3600]);
    expect(data.managerLedger.find(e => e.kind === 'consignment' && e.merchandiseDelta > 0)?.reversalOf)
      .toBe(data.managerLedger.find(e => e.kind === 'consignment' && e.merchandiseDelta < 0)?.id);
    expect(data.debts).toHaveLength(0);
    // Retrait impossible après rejet, motif visible.
    expect(() => applyCommand(data, { type: 'consignment.withdraw',
      payload: { id: consignmentId, employeeId: 'serveuse', date: day } }, manager))
      .toThrow(/rejetée par l’administrateur.*Bouteilles non retrouvées/);
    // Fiche journalière : argent remboursé hors point, validation exacte.
    data = pointAndFinalize(data, 0);
    expect(data.dailyManagerPoints).toMatchObject([{ cash: 0, total: 0 }]);
    expect(balance(data)).toBe(balanceBefore - 3600);
    expect(pendingApprovalCount(data)).toBe(0);
  });
});

describe('approbation administrateur — fuite rejetée, consignation approuvée', () => {
  it('stock et responsabilité restaurés, perte hors totaux et inventaire, retrait après approbation', () => {
    const before = stocked();
    const balanceBefore = balance(before);
    let data = loss(before, { quantity: 4, reason: 'casse' }); // 2 400 provisoires
    data = consign(data, { quantity: 4, paid: false }); // 2 400 à payer
    const lossId = data.movements.find(m => m.type === 'loss')!.id;
    const consignmentId = data.consignments![0].id;
    expect(data.products[0].stock).toBe(68);
    expect(balance(data)).toBe(balanceBefore - 2400);
    // Rejet de la casse : tout est annulé, ligne conservée rejetée + motif.
    data = decideLoss(data, lossId, 'rejected', 'Bouteilles retrouvées pleines au comptoir');
    expect(data.products[0]).toMatchObject({ stock: 72, reserveStock: 24 });
    expect(balance(data)).toBe(balanceBefore);
    expect(data.managerLedger.filter(e => e.kind === 'loss').map(e => e.merchandiseDelta))
      .toEqual([-2400, 2400]);
    expect(allLossesInRange(data, day, day)).toMatchObject([
      { approvalStatus: 'rejected', decisionReason: 'Bouteilles retrouvées pleines au comptoir' }]);
    expect(lossesInRange(data, day, day)).toHaveLength(0);
    expect(lossTotals(allLossesInRange(data, day, day))).toMatchObject({ quantity: 0, saleAmount: 0, count: 0 });
    expect(reportAggregates(data, [], [manager], day, day).managers[0]?.losses ?? 0).toBe(0);
    expect(recap(data, [], day)).toContain('rejetée par l’administrateur');
    // Inventaire : le stock restauré ne fausse pas le vendu déduit.
    data.inventoryBaselines = [{ productId: 'castel', quantity: 72, at: shiftDate(day, -1) + 'T00:00:00.000Z' }];
    data.movements = data.movements.filter(m => m.type === 'loss');
    for (const m of data.movements) m.recordedAt = `${day}T08:00:00.000Z`;
    expect(inventoryPreview(data, data.products[0], 72)).toMatchObject({ losses: 0, sold: 0, gap: 0 });
    // Approbation de la consignation : retrait possible, payé au retrait.
    expect(() => applyCommand(data, { type: 'consignment.withdraw',
      payload: { id: consignmentId, employeeId: 'serveuse-2', date: day } }, manager))
      .toThrow('en attente d’approbation');
    data = decideConsignment(data, consignmentId, 'approved');
    expect(data.consignments![0]).toMatchObject({ approvalStatus: 'approved', decidedBy: admin.id, status: 'pending' });
    data = applyCommand(data, { type: 'consignment.withdraw',
      payload: { id: consignmentId, employeeId: 'serveuse-2', date: day } }, manager);
    expect(data.consignments![0].status).toBe('withdrawn');
    expect(data.products[0].stock).toBe(68);
    expect(balance(data)).toBe(balanceBefore - 2400);
    data = pointAndFinalize(data, 2400);
    expect(balance(data)).toBe(balanceBefore - 2400); // pas de double déduction
    expect(data.debts).toHaveLength(0);
  });

  it('rejet d’une consignation à payer : simple annulation, aucun argent', () => {
    let data = consign(stocked(), { paid: false });
    const id = data.consignments![0].id;
    const balanceBefore = balance(data);
    data = decideConsignment(data, id, 'rejected', 'Client inconnu, rien au comptoir');
    expect(data.consignments![0]).toMatchObject({ status: 'cancelled', approvalStatus: 'rejected' });
    expect(consignedQuantity(data, 'castel')).toBe(0);
    expect(balance(data)).toBe(balanceBefore);
    expect(data.managerLedger.filter(e => e.kind === 'consignment')).toHaveLength(0);
  });

  it('rejet d’une consignation payée refusé si le point du jour est déjà validé', () => {
    let data = consign(stocked()); // 3 600 payés, en attente d'approbation
    const id = data.consignments![0].id;
    data = pointAndFinalize(data, 3600);
    expect(() => decideConsignment(data, id, 'rejected', 'Non constatée'))
      .toThrow(/point du jour.*déjà validé.*corrigez d’abord ce point/);
    // L'approbation reste possible après validation du point ; le retrait
    // se fera à la prochaine journée de service (journée clôturée).
    data = decideConsignment(data, id, 'approved');
    expect(data.consignments![0]).toMatchObject({ approvalStatus: 'approved', status: 'pending' });
  });
});

describe('enregistrements de l’administrateur et anciens enregistrements', () => {
  it('administrateur : approuvés d’emblée, retrait immédiat', () => {
    let data = loss(stocked(), { source: 'reserve', quantity: 2 }, admin);
    expect(data.movements.find(m => m.type === 'loss'))
      .toMatchObject({ approvalStatus: 'approved', decidedBy: admin.id });
    expect(data.products[0]).toMatchObject({ stock: 70, reserveStock: 22 });
    data = consign(data, { paid: false, managerId: manager.id }, admin);
    expect(data.consignments![0]).toMatchObject({ approvalStatus: 'approved', decidedBy: admin.id });
    data = applyCommand(data, { type: 'consignment.withdraw',
      payload: { id: data.consignments![0].id, employeeId: 'serveuse', date: day } }, manager);
    expect(data.consignments![0].status).toBe('withdrawn');
    expect(pendingApprovalCount(data)).toBe(0);
  });

  it('sans champ d’approbation : traité comme approuvé partout', () => {
    let data = loss(stocked());
    data = consign(data, { paid: false });
    const movement = data.movements.find(m => m.type === 'loss')!;
    delete movement.approvalStatus; delete movement.decidedBy; delete movement.decidedAt;
    const consignment = data.consignments![0];
    delete consignment.approvalStatus; delete consignment.decidedBy; delete consignment.decidedAt;
    expect(approvalOf(movement)).toBe('approved');
    expect(approvalOf(consignment)).toBe('approved');
    expect(lossTotals(lossesInRange(data, day, day)).quantity).toBe(6);
    expect(pendingApprovalCount(data)).toBe(0);
    expect(() => decideLoss(data, movement.id, 'approved')).toThrow('déjà approuvée');
    data = applyCommand(data, { type: 'consignment.withdraw',
      payload: { id: consignment.id, employeeId: 'serveuse', date: day } }, manager);
    expect(data.consignments![0].status).toBe('withdrawn');
  });

  it('fuite en réserve rejetée : réserve et stock restaurés', () => {
    let data = loss(stocked(), { source: 'reserve', quantity: 3 }, admin);
    const movement = data.movements.find(m => m.type === 'loss')!;
    // Déclaration en attente (cas limite) : la restauration vise la réserve.
    movement.approvalStatus = 'pending'; movement.decidedBy = undefined; movement.decidedAt = undefined;
    expect(data.products[0]).toMatchObject({ stock: 69, reserveStock: 21 });
    data = decideLoss(data, movement.id, 'rejected', 'Réserve recomptée, rien ne manque');
    expect(data.products[0]).toMatchObject({ stock: 72, reserveStock: 24 });
    expect(data.managerLedger.filter(e => e.kind === 'loss')).toHaveLength(0);
  });
});

describe('correction dans les 5 heures et approbation', () => {
  it('après décision, le gérant ne corrige plus ; suppression par l’admin supprime la décision', () => {
    let data = stocked();
    data.correctionVersion = 1; data.operations = [];
    data = loss(data, { quantity: 2 });
    const lossId = data.movements.find(m => m.type === 'loss')!.id;
    const operation = data.operations!.find(o => o.command.type === 'stock.loss')!;
    data = decideLoss(data, lossId, 'approved');
    expect(() => applyCommand(data, { type: 'operation.edit', payload: { id: operation.id,
      version: operation.version, reason: 'Quantité à corriger',
      payload: { id: lossId, productId: 'castel', quantity: 3, reason: 'fuite', source: 'counter', date: day, note: '' } } }, manager))
      .toThrow('déjà été traitée par l’administrateur');
    const current = data.operations!.find(o => o.id === operation.id)!;
    data = applyCommand(data, { type: 'operation.delete', payload: { id: operation.id,
      version: current.version, reason: 'Déclaration saisie par erreur' } }, admin);
    expect(data.movements.some(m => m.id === lossId)).toBe(false);
    expect(data.operations!.find(o => o.command.type === 'stock.loss.decide')?.deleted).toBe(true);
    expect(data.products[0].stock).toBe(72);
  });
});

describe('approbations en PostgreSQL (migration 029)', () => {
  it('deux rôles, décisions, retrait bloqué puis possible, correction rejouée, accès direct refusé', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const { readFile, readdir } = await import('node:fs/promises');
    const db = new PGlite();
    const sqlAdmin = randomUUID(), sqlManager = randomUUID();
    const sessions = new Map<string, string>();
    const asUser = (id: string) => db.query(
      "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id) })]);
    const command = (type: string, payload: object, id = randomUUID()) =>
      db.query('select public.apply_command($1,$2::jsonb)', [id, JSON.stringify({ type, payload })]).then(() => id);
    const snapshot = async () => (await db.query<{ result: { data: Data } }>(
      'select public.get_snapshot() result')).rows[0].result.data;
    const ledgerBalance = (data: Data) => data.managerLedger
      .filter(e => e.managerId === sqlManager).reduce((n, e) => n + e.merchandiseDelta, 0);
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
      // Idempotence : la migration 029 se réexécute sans erreur.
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
      await command('product.create', { id: pid, name: 'Castel approbation', family: 'sobebra', category: 'Locale',
        pack: 24, cost: 400, price: 600, casePrice: 12000, stock: 72, threshold: 24 });
      for (const [id, name] of [[afi, 'Afi'], [mawule, 'Mawulé']] as const)
        await command('employee.create', { id, name, phone: '', sponsor: '', hiredOn: shiftDate(day, -90),
          salary: 30000, color: '#dddddd', restDay: rest });
      await command('inventory.record', { id: randomUUID(), date: day, kind: 'initial', note: 'Départ',
        lines: [{ productId: pid, actual: 72 }] });
      await command('manager.entrust', { id: randomUUID(), managerId: sqlManager, date: day,
        note: 'Remise comptoir', lines: [{ productId: pid, quantity: 48 }] });
      let data = await snapshot();
      expect(data.approvalVersion).toBe(1);
      const balanceBefore = ledgerBalance(data); // 24 000

      // Scénario 1 : le gérant enregistre une fuite et une consignation payée.
      await asUser(sqlManager);
      const lossId = randomUUID();
      const lossRequest = await command('stock.loss', { id: lossId, productId: pid, quantity: 6,
        reason: 'fuite', source: 'counter', date: day, note: '' });
      const paidId = randomUUID();
      await command('consignment.create', { id: paidId, productId: pid, quantity: 6,
        clientName: 'M. Koffi', employeeId: afi, date: day, paid: true });
      data = await snapshot();
      expect(data.movements.find(m => m.id === lossId))
        .toMatchObject({ approvalStatus: 'pending', createdBy: sqlManager });
      expect(data.consignments?.find(c => c.id === paidId))
        .toMatchObject({ approvalStatus: 'pending', createdBy: sqlManager, status: 'pending' });
      expect(data.products.find(p => p.id === pid)).toMatchObject({ stock: 66, reserveStock: 24 });
      expect(ledgerBalance(data)).toBe(balanceBefore - 7200);
      // Retrait bloqué, décision par le gérant refusée, rejet sans motif refusé.
      await expect(command('consignment.withdraw', { id: paidId, employeeId: afi, date: day }))
        .rejects.toThrow('en attente d’approbation de l’administrateur');
      await expect(command('stock.loss.decide', { id: lossId, decision: 'approved' }))
        .rejects.toThrow('Seul l’administrateur');
      await asUser(sqlAdmin);
      await expect(command('consignment.decide', { id: paidId, decision: 'rejected', reason: '' }))
        .rejects.toThrow('motif du rejet');
      // L'administrateur approuve la fuite, rejette la consignation.
      await command('stock.loss.decide', { id: lossId, decision: 'approved' });
      await command('consignment.decide', { id: paidId, decision: 'rejected',
        reason: 'Bouteilles non retrouvées au comptoir' });
      data = await snapshot();
      expect(data.movements.find(m => m.id === lossId))
        .toMatchObject({ approvalStatus: 'approved', decidedBy: sqlAdmin });
      expect(data.consignments?.find(c => c.id === paidId))
        .toMatchObject({ status: 'cancelled', approvalStatus: 'rejected', decidedBy: sqlAdmin,
          decisionReason: 'Bouteilles non retrouvées au comptoir' });
      expect(data.products.find(p => p.id === pid)?.stock).toBe(66);
      expect(ledgerBalance(data)).toBe(balanceBefore - 3600);
      expect(data.managerLedger.filter(e => e.kind === 'consignment').map(e => e.merchandiseDelta))
        .toEqual([-3600, 3600]);
      expect(data.debts).toHaveLength(0);
      await asUser(sqlManager);
      await expect(command('consignment.withdraw', { id: paidId, employeeId: afi, date: day }))
        .rejects.toThrow(/rejetée par l’administrateur/);

      // Scénario 2 (inverse) : casse rejetée, consignation approuvée puis retirée.
      const loss2Id = randomUUID();
      await command('stock.loss', { id: loss2Id, productId: pid, quantity: 4,
        reason: 'casse', source: 'counter', date: day, note: '' });
      const unpaidId = randomUUID();
      await command('consignment.create', { id: unpaidId, productId: pid, quantity: 4,
        clientName: 'Mme Dossou', employeeId: afi, date: day, paid: false });
      data = await snapshot();
      expect(data.products.find(p => p.id === pid)?.stock).toBe(62);
      await asUser(sqlAdmin);
      await command('stock.loss.decide', { id: loss2Id, decision: 'rejected',
        reason: 'Bouteilles retrouvées pleines' });
      await command('consignment.decide', { id: unpaidId, decision: 'approved' });
      data = await snapshot();
      expect(data.products.find(p => p.id === pid)?.stock).toBe(66); // casse restaurée
      expect(data.movements.find(m => m.id === loss2Id))
        .toMatchObject({ approvalStatus: 'rejected', decisionReason: 'Bouteilles retrouvées pleines' });
      expect(ledgerBalance(data)).toBe(balanceBefore - 3600);
      await asUser(sqlManager);
      await command('consignment.withdraw', { id: unpaidId, employeeId: mawule, date: day });
      data = await snapshot();
      expect(data.consignments?.find(c => c.id === unpaidId)?.status).toBe('withdrawn');
      expect(data.products.find(p => p.id === pid)?.stock).toBe(62);
      expect(ledgerBalance(data)).toBe(balanceBefore - 6000);
      // Point du jour : 2 400 payés au retrait, validation sans double compte.
      await command('day.employee', { id: randomUUID(), date: day, employeeId: afi, status: 'worked',
        cash: 2400, momo: 0, shortage: 0, clientCredits: [] });
      await command('day.employee', { id: randomUUID(), date: day, employeeId: mawule, status: 'absent',
        cash: 0, momo: 0, shortage: 0, clientCredits: [] });
      await command('day.finalize', { id: randomUUID(), date: day, managerId: sqlManager, other: 0, note: 'Point' });
      data = await snapshot();
      expect(data.dailyManagerPoints).toMatchObject([{ cash: 2400, total: 2400 }]);
      expect(ledgerBalance(data)).toBe(balanceBefore - 6000);
      // Rejet d'une consignation payée après validation du point : refusé.
      const lateId = randomUUID();
      await expect(command('consignment.create', { id: lateId, productId: pid, quantity: 2,
        clientName: 'Client tardif', employeeId: afi, date: day, paid: true }))
        .rejects.toThrow('journée est déjà clôturée');

      // Inventaire : la casse rejetée ne fausse pas le vendu déduit.
      await asUser(sqlAdmin);
      await command('inventory.record', { id: randomUUID(), date: day, kind: 'periodic', note: 'Comptage',
        lines: [{ productId: pid, actual: 62 }] });
      data = await snapshot();
      expect(data.inventories?.at(-1)?.lines[0])
        .toMatchObject({ losses: 6, consignmentWithdrawals: 4, consigned: 0, sold: 0, gap: 0 });

      // Correction 5 h : le gérant ne corrige plus après décision ;
      // l'administrateur corrige, la décision est rejouée sur la nouvelle quantité.
      const operation = data.operations?.find(o => o.id === lossRequest);
      expect(operation).toBeTruthy();
      await asUser(sqlManager);
      await expect(command('operation.edit', { id: lossRequest, version: operation!.version,
        reason: 'Quantité à corriger',
        payload: { id: lossId, productId: pid, quantity: 5, reason: 'fuite', source: 'counter', date: day, note: '' } }))
        .rejects.toThrow('déjà été traitée par l’administrateur');
      await asUser(sqlAdmin);
      data = await snapshot();
      const current = data.operations?.find(o => o.id === lossRequest)!;
      await command('operation.edit', { id: lossRequest, version: current.version,
        reason: 'Quantité constatée corrigée',
        payload: { id: lossId, productId: pid, quantity: 5, reason: 'fuite', source: 'counter', date: day, note: '' } });
      data = await snapshot();
      expect(data.movements.find(m => m.id === lossId))
        .toMatchObject({ quantity: -5, approvalStatus: 'approved', decidedBy: sqlAdmin });
      expect(data.products.find(p => p.id === pid)?.stock).toBe(62); // compté d’inventaire rejoué, témoin inchangé
      expect(ledgerBalance(data)).toBe(balanceBefore - 5400);

      // Accès direct refusé aux fonctions internes.
      await expect(db.query('select public.apply_command_approval($1,$2::jsonb)',
        [randomUUID(), JSON.stringify({ type: 'stock.loss.decide', payload: {} })]))
        .rejects.toThrow(/permission denied/);
      await expect(db.query('select public.approval_mark_created($1::jsonb)',
        [JSON.stringify({ type: 'stock.loss', payload: {} })]))
        .rejects.toThrow(/permission denied/);
    } finally {
      await db.close();
    }
  }, 180000);
});
