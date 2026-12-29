import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { emptyData } from '../src/lib/seed';
import { applyCommand, managerFamilyBalance } from '../src/lib/domain';
import { theoreticalValues, managerTheoretical } from '../src/lib/inventory-cycle';
import { stockBreakdown } from '../src/lib/stock-display';
import { calculatePeriod } from '../src/lib/business';
import { shiftDate, today } from '../src/lib/format';
import type { Data, Profile } from '../src/types';

const admin: Profile = { id: randomUUID(), name: 'Admin', role: 'admin' };
const manager: Profile = { id: randomUUID(), name: 'Gérant', role: 'manager' };
const day = today();

function fixture(): Data {
  const data = emptyData();
  Object.assign(data, { featureVersion: 4, reserveVersion: 1, lossVersion: 1, inventoryCycleVersion: 1,
    dailyReceiptVersion: 1, dailyReceiptStartsOn: shiftDate(day, -30), dailyControlVersion: 1,
    attendanceStartsOn: day, attendance: [], dailyManagerPoints: [], inventories: [], inventoryBaselines: [] });
  data.products.push(
    { id: 'castel', name: 'Castel', category: 'Locale', family: 'sobebra', pack: 24, casePrice: 12000, price: 600, priceQuantity: 1, cost: 400, threshold: 24, stock: 0, reserveStock: 0, stockUnit: 'bottle' },
    { id: 'voddy', name: 'Voddy', category: 'Autre', family: 'other', pack: 1, price: 1000, priceQuantity: 1, cost: 600, threshold: 10, stock: 0, reserveStock: 0, stockUnit: 'bottle' });
  const rest = (new Date(`${day}T12:00:00Z`).getUTCDay() + 1) % 7;
  data.employees.push(
    { id: 'serveuse', name: 'Serveuse Test', salary: 30000, phone: '', sponsor: '', hiredOn: shiftDate(day, -90), color: '#ddd', status: 'active', restDay: rest },
    { id: 'gerant-paie', name: 'Gérant Test', salary: 60000, phone: '', sponsor: '', hiredOn: shiftDate(day, -90), color: '#ddd', status: 'active', restDay: rest });
  return data;
}
const supply = (data: Data, productId: string, quantity: number) =>
  applyCommand(data, { type: 'stock.supply', payload: { id: randomUUID(), productId, quantity, date: day, note: 'Fournisseur', supplier: 'Fournisseur' } }, admin);
const entrust = (data: Data, lines: { productId: string; quantity: number }[]) =>
  applyCommand(data, { type: 'manager.entrust', payload: { id: randomUUID(), managerId: manager.id, date: day, lines, note: 'Remise comptoir' } }, admin);

describe('stock disponible après consignation', () => {
  it('Castel : 2 casiers approvisionnés puis confiés = 0 disponible, 48 confiées, 48 total, réserve vide', () => {
    let data = supply(fixture(), 'castel', 48);
    data = entrust(data, [{ productId: 'castel', quantity: 48 }]);
    const castel = data.products[0];
    expect(stockBreakdown(castel, 1)).toMatchObject({ available: 0, counter: 48, total: 48, badge: 'Réserve vide' });
    expect(() => entrust(data, [{ productId: 'castel', quantity: 1 }])).toThrow('Réserve insuffisante');
  });
  it('partiel, bouteilles libres, produit Autres et réserve inconnue sans zéro inventé', () => {
    let data = supply(fixture(), 'castel', 50);
    data = supply(data, 'voddy', 10);
    data = entrust(data, [{ productId: 'castel', quantity: 30 }, { productId: 'voddy', quantity: 4 }]);
    expect(stockBreakdown(data.products[0], 1)).toMatchObject({ available: 20, counter: 30, total: 50, badge: 'Réserve basse' });
    expect(stockBreakdown(data.products[1], 1)).toMatchObject({ available: 6, counter: 4, total: 10 });
    const unknown = { ...data.products[0], reserveStock: null };
    expect(stockBreakdown(unknown, 1)).toMatchObject({ available: null, counter: null, badge: 'Réserve à compter' });
    expect(stockBreakdown(data.products[0], undefined).available).toBeNull();
  });
});

describe('casses et fuites', () => {
  function stocked() {
    let data = supply(fixture(), 'castel', 72);
    data = entrust(data, [{ productId: 'castel', quantity: 48 }]);
    return data;
  }
  it('1 casse comptoir + 1 fuite réserve : bons endroits, aucun débit, solde réduit de la seule casse', () => {
    let data = stocked();
    const before = managerFamilyBalance(data, manager.id).merchandise;
    data = applyCommand(data, { type: 'stock.loss', payload: { id: randomUUID(), productId: 'castel', quantity: 1, reason: 'casse', source: 'counter', date: day, note: '' } }, manager);
    data = applyCommand(data, { type: 'stock.loss', payload: { id: randomUUID(), productId: 'castel', quantity: 1, reason: 'fuite', source: 'reserve', date: day, note: '' } }, admin);
    expect(data.products[0]).toMatchObject({ stock: 70, reserveStock: 23 });
    expect(managerFamilyBalance(data, manager.id).merchandise).toBe(before - 600);
    expect(data.debts).toHaveLength(0);
    expect(data.managerLedger.filter(e => e.kind === 'loss')).toMatchObject([{ merchandiseDelta: -600, cashDelta: 0, momoDelta: 0, employeeDebt: 0 }]);
    expect(data.movements.filter(m => m.type === 'loss')).toHaveLength(2);
  });
  it('limites : source vide, quantité excessive, mauvais rôle, version absente', () => {
    const data = stocked();
    expect(() => applyCommand(data, { type: 'stock.loss', payload: { id: randomUUID(), productId: 'castel', quantity: 49, reason: 'casse', source: 'counter', date: day, note: '' } }, manager)).toThrow('stock du comptoir disponible');
    expect(() => applyCommand(data, { type: 'stock.loss', payload: { id: randomUUID(), productId: 'castel', quantity: 1, reason: 'fuite', source: 'reserve', date: day, note: '' } }, manager)).toThrow('administrateur');
    const old = stocked(); delete old.lossVersion;
    expect(() => applyCommand(old, { type: 'stock.loss', payload: { id: randomUUID(), productId: 'castel', quantity: 1, reason: 'casse', source: 'counter', date: day, note: '' } }, manager)).toThrow('Actualisez');
  });
});

describe('cycle d’inventaire complet', () => {
  it('départ, ventes par famille, approvisionnement, théorique annoncé, écart imputé une fois, paie, stock témoin', () => {
    // 1) Inventaire de départ : 4 casiers Castel + 100 Voddy, évalués.
    let data = supply(fixture(), 'castel', 96);
    data = supply(data, 'voddy', 100);
    data = applyCommand(data, { type: 'inventory.record', payload: { id: randomUUID(), date: day, kind: 'initial', note: 'Inventaire de départ', lines: [{ productId: 'castel', actual: 96 }, { productId: 'voddy', actual: 100 }] } }, admin);
    expect(theoreticalValues(data).total).toEqual({ sobebra: 48000, other: 100000, total: 148000 });
    // Remise au comptoir : 2 casiers Castel (24 000) + 50 Voddy (50 000).
    data = entrust(data, [{ productId: 'castel', quantity: 48 }, { productId: 'voddy', quantity: 50 }]);
    // Casse comptoir déclarée avant le point : exclue de l'écart d'inventaire.
    data = applyCommand(data, { type: 'stock.loss', payload: { id: randomUUID(), productId: 'voddy', quantity: 2, reason: 'casse', source: 'counter', managerId: manager.id, date: day, note: '' } }, admin);
    // 2) Ventes du point : 20 000 dont 8 000 autres, manquant quotidien 1 000 déjà en dette serveuse.
    data = applyCommand(data, { type: 'day.employee', payload: { id: randomUUID(), date: day, employeeId: 'serveuse', status: 'worked', cash: 17000, momo: 2000, shortage: 1000, clientCredits: [] } }, manager);
    data = applyCommand(data, { type: 'day.employee', payload: { id: randomUUID(), date: day, employeeId: 'gerant-paie', status: 'absent', cash: 0, momo: 0, shortage: 0, clientCredits: [] } }, manager);
    data = applyCommand(data, { type: 'day.finalize', payload: { id: randomUUID(), date: day, managerId: manager.id, other: 8000, note: 'Point' } }, manager);
    expect(managerTheoretical(data, manager.id)).toMatchObject({ sobebra: 12000, other: 40000, total: 52000 });
    expect(data.debts).toMatchObject([{ employeeId: 'serveuse', balance: 1000 }]);
    // 3) Approvisionnement : +1 casier en réserve, théorique total augmente, comptoir inchangé.
    data = supply(data, 'castel', 24);
    const values = theoreticalValues(data);
    expect(values.reserve).toEqual({ sobebra: 36000, other: 50000, total: 86000 });
    expect(managerTheoretical(data, manager.id).total).toBe(52000);
    // 4-6) Comptage manuel du comptoir : Sobebra 11 000, autres 40 000.
    // Manquant nouveau = 1 000 seulement (ni le manquant quotidien, ni la casse, ni la réserve).
    const inventoryId = randomUUID();
    data = applyCommand(data, { type: 'manager.inventory', payload: { id: inventoryId, managerId: manager.id, date: day, actual: 51000, chargeShortage: true, actualSobebra: 11000, actualOther: 40000, employeeId: 'gerant-paie', note: 'Inventaire mensuel' } }, admin);
    expect(data.managerInventories.at(-1)).toMatchObject({ expected: 52000, actual: 51000, shortage: 1000, surplus: 0, validated: true });
    const managerDebts = data.debts.filter(d => d.managerInventoryId === inventoryId);
    expect(managerDebts).toHaveLength(1);
    expect(managerDebts[0]).toMatchObject({ employeeId: 'gerant-paie', managerId: manager.id, balance: 1000, kind: 'shortage' });
    // 7) Stock témoin : le compté devient la base ; nouvel approvisionnement/remise dessus.
    expect(managerTheoretical(data, manager.id)).toMatchObject({ sobebra: 11000, other: 40000, total: 51000 });
    data = entrust(data, [{ productId: 'castel', quantity: 24 }]);
    expect(managerTheoretical(data, manager.id)).toMatchObject({ sobebra: 23000, other: 40000, total: 63000 });
    // Paie du mois : retenue de la dette d'inventaire sur la fiche du gérant.
    const period = { id: randomUUID(), employeeId: 'gerant-paie', month: day.slice(0, 7), startsOn: `${day.slice(0, 7)}-01`, endsOn: day, scheduledOn: day, delayDays: 5, status: 'open' as const, monthlySalary: 60000, base: 0, bonus: 0, daysWorked: 0, unpaidDays: 0, deductions: 0, adjustments: 0, net: 0, reservations: [], adjustmentIds: [] };
    const calculated = calculatePeriod(data, period, 0);
    expect(calculated.reservations).toMatchObject([{ debtId: managerDebts[0].id, amount: 1000 }]);
    expect(calculated.deductions).toBe(1000);
  });
  it('écart nul : aucune dette ; surplus : signalé, aucun crédit, compté devient témoin', () => {
    let data = supply(fixture(), 'voddy', 50);
    data = entrust(data, [{ productId: 'voddy', quantity: 50 }]);
    data = applyCommand(data, { type: 'manager.inventory', payload: { id: randomUUID(), managerId: manager.id, date: day, actual: 50000, chargeShortage: true, actualSobebra: 0, actualOther: 50000, note: 'Inventaire exact' } }, admin);
    expect(data.debts).toHaveLength(0);
    data = applyCommand(data, { type: 'manager.inventory', payload: { id: randomUUID(), managerId: manager.id, date: day, actual: 53000, chargeShortage: true, actualSobebra: 0, actualOther: 53000, note: 'Surplus constaté' } }, admin);
    expect(data.managerInventories.at(-1)).toMatchObject({ shortage: 0, surplus: 3000 });
    expect(data.debts).toHaveLength(0);
    expect(managerTheoretical(data, manager.id).other).toBe(53000);
    expect(data.managerLedger.at(-1)).toMatchObject({ kind: 'inventory_adjustment', cashDelta: 0, momoDelta: 0, employeeDebt: 0 });
  });
  it('le gérant ne peut pas valider/imputer lui-même ; réserve jamais imputée', () => {
    let data = supply(fixture(), 'castel', 96);
    data = entrust(data, [{ productId: 'castel', quantity: 48 }]);
    expect(() => applyCommand(data, { type: 'manager.inventory', payload: { id: randomUUID(), managerId: manager.id, date: day, actual: 0, chargeShortage: true, actualSobebra: 0, actualOther: 0, note: 'Auto-validation' } }, manager)).toThrow('administrateur');
    // Comptoir exact malgré une réserve théorique de 24 000 : aucune dette.
    data = applyCommand(data, { type: 'manager.inventory', payload: { id: randomUUID(), managerId: manager.id, date: day, actual: 24000, chargeShortage: true, actualSobebra: 24000, actualOther: 0, note: 'Comptoir exact' } }, admin);
    expect(data.debts).toHaveLength(0);
  });
});
