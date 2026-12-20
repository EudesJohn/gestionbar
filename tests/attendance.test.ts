import { describe, expect, it } from 'vitest';
import { applyCommand, managerFamilyBalance } from '../src/lib/domain';
import { assertDailyAttendance, recordAttendance, weekdayOf } from '../src/lib/attendance';
import { calculatePeriod } from '../src/lib/business';
import { emptyData } from '../src/lib/seed';
import { today } from '../src/lib/format';
import type { Attendance, Command, Data, Employee, PayPeriod, Product, Profile } from '../src/types';

const admin: Profile = { id: 'admin', name: 'Admin', role: 'admin' };
const manager: Profile = { id: 'manager', name: 'Gérant', role: 'manager' };
const otherDay = (date: string) => (weekdayOf(date) + 1) % 7;

function fixture(): Data {
  const data = emptyData();
  data.featureVersion = 4;
  data.settings.paymentDelayDays = 5;
  return data;
}

function employee(id: string, overrides: Partial<Employee> = {}): Employee {
  return {
    id, name: `Employée ${id}`, phone: '', sponsor: '', hiredOn: '2026-01-01', salary: 30000,
    status: 'active', restDay: 0, color: '#dddddd', approvalStatus: 'approved', ...overrides,
  };
}

function ids() {
  let next = 0;
  return () => `generated-${++next}`;
}

function attendance(id: string, employeeId: string, date: string, status: Attendance['status']): Attendance {
  return { id, employeeId, date, status, author: admin.id, createdAt: `${date}T23:00:00.000Z` };
}

describe('attendance rules in the domain', () => {
  it('limits a completed week to one paid rest without converting an absence into a rest', () => {
    const data = fixture();
    data.dailyControlVersion = 1; data.attendanceStartsOn = '2026-03-02';
    data.employees.push(employee('server', { attendanceFrom: '2026-03-02', restDay: 0 }));
    data.attendance = Array.from({ length: 7 }, (_, i) => attendance(`day-${i}`, 'server', `2026-03-0${i + 2}`, 'worked'));
    expect(() => assertDailyAttendance(data, '2026-03-08')).not.toThrow();
    data.attendance[6].status = 'rest';
    expect(() => assertDailyAttendance(data, '2026-03-08')).not.toThrow();
    data.attendance[0].status = 'rest';
    expect(() => assertDailyAttendance(data, '2026-03-08')).toThrow('Une seule journée de repos');
    data.attendanceStartsOn = '2026-03-04'; data.employees[0].attendanceFrom = '2026-03-04'; data.attendance[6].status = 'worked';
    expect(() => assertDailyAttendance(data, '2026-03-08')).not.toThrow();
  });
  it('requires a daily classification for every approved roster member at controlled close', () => {
    const data = fixture();
    const date = today();
    data.dailyControlVersion = 1;
    data.attendanceStartsOn = date;
    const restDay = otherDay(date);
    data.employees.push(
      employee('approved-one', { attendanceFrom: date, restDay }),
      employee('approved-two', { attendanceFrom: date, restDay }),
      employee('pending', { approvalStatus: 'pending', attendanceFrom: date }),
      employee('departed', { status: 'departed', departedOn: '2026-01-02', attendanceFrom: date }),
    );

    expect(() => applyCommand(data, {
      type: 'day.close', payload: { date, note: '', attendance: [{ employeeId: 'approved-one', status: 'worked' }] },
    }, admin, { uid: ids(), now: `${date}T23:59:00.000Z` })).toThrow('chaque serveuse');

    const closed = applyCommand(data, {
      type: 'day.close', payload: { date, note: '', attendance: [
        { employeeId: 'approved-one', status: 'worked' },
        { employeeId: 'approved-two', status: 'absent' },
      ] },
    }, admin, { uid: ids(), now: `${date}T23:59:00.000Z` });

    expect(closed.attendance?.map(row => [row.employeeId, row.status])).toEqual([
      ['approved-one', 'worked'], ['approved-two', 'absent'],
    ]);
    expect(closed.closures.map(closure => closure.date)).toEqual([date]);
  });

  it('allows at most one rest day from Monday through Sunday, then resets Monday', () => {
    const data = fixture();
    data.employees.push(employee('server', { attendanceFrom: '2026-01-01', restDay: 1 }));
    data.attendance = [attendance('existing-rest', 'server', '2026-01-06', 'rest')];
    const record = ids();

    expect(() => recordAttendanceForDate(data, '2026-01-05', 'rest', record)).toThrow('déjà un jour de repos');
    recordAttendanceForDate(data, '2026-01-12', 'rest', record);

    expect(data.attendance?.filter(row => row.status === 'rest').map(row => row.date)).toEqual(['2026-01-06', '2026-01-12']);
  });

  it('rejects a pending hire from sales and payroll until admin approval', () => {
    const source = fixture();
    source.products.push({
      id: 'bottle', name: 'Boisson', category: 'Locale', family: 'other', pack: 1, stock: 10,
      cost: 200, price: 500, threshold: 1, stockUnit: 'bottle',
    });
    const data = applyCommand(source, {
      type: 'employee.create', payload: {
        id: 'pending-hire', name: 'Nouvelle employée', phone: '', sponsor: '', hiredOn: today(), salary: 30000,
        restDay: otherDay(today()), color: '#dddddd', status: 'active',
      },
    }, manager, { uid: ids(), now: `${today()}T12:00:00.000Z` });
    expect(data.employees[0]).toMatchObject({ approvalStatus: 'pending', salary: 0 });

    expect(() => applyCommand(data, {
      type: 'sheet.create', payload: {
        id: 'pending-sale', date: today(), employeeId: 'pending-hire', lines: [], cash: 0, momo: 0, expense: 0,
        expenseNote: '', deposit: 0, credit: 0, client: '', note: '', shortage: 0, status: 'validated', createdAt: '',
      },
    }, admin)).toThrow('attend l’approbation');
    expect(() => applyCommand(data, {
      type: 'payroll.open', payload: { id: 'pending-period', employeeId: 'pending-hire', month: today().slice(0, 7) },
    }, admin)).toThrow('attend l’approbation');

    const approved = applyCommand(data, {
      type: 'employee.approve', payload: { id: 'pending-hire', salary: 30000, hiredOn: today() },
    }, admin);
    expect(applyCommand(approved, {
      type: 'sheet.create', payload: {
        id: 'approved-sale', date: today(), employeeId: 'pending-hire',
        lines: [{ productId: 'bottle', received: 1, sold: 1, price: 500, cost: 200 }], cash: 500, momo: 0,
        expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', note: '', shortage: 0,
        status: 'validated', createdAt: '',
      },
    }, admin).sheets.map(sheet => sheet.id)).toContain('approved-sale');
    expect(applyCommand(approved, {
      type: 'payroll.open', payload: { id: 'approved-period', employeeId: 'pending-hire', month: today().slice(0, 7) },
    }, admin).payPeriods?.map(period => period.id)).toContain('approved-period');
  });

  it('denies managers approval, rejection, release decisions, and attendance correction commands', () => {
    const data = fixture();
    data.employees.push(employee('active'), employee('pending', { approvalStatus: 'pending', salary: 0 }));
    data.attendance = [attendance('row', 'active', today(), 'worked')];
    const commands: Command[] = [
      { type: 'employee.depart.approve', payload: { id: 'active' } },
      { type: 'employee.depart.reject', payload: { id: 'active', reason: 'Refusée par le gérant' } },
      { type: 'employee.reject', payload: { id: 'pending', reason: 'Demande non retenue' } },
      { type: 'employee.approve', payload: { id: 'pending', salary: 30000, hiredOn: today() } },
      { type: 'attendance.correct', payload: { id: 'row', status: 'absent', reason: 'Erreur de saisie corrigée' } },
    ];

    for (const command of commands) {
      expect(() => applyCommand(data, command, manager)).toThrow('rôle');
    }
  });

  it('keeps a manager release request pending until an administrator approves and removes the employee from the roster', () => {
    let data = fixture();
    data.employees.push(employee('active'));
    data = applyCommand(data, {
      type: 'employee.depart', payload: { id: 'active', date: today(), reason: 'Mauvaise conduite pendant le service' },
    }, manager, { uid: ids(), now: `${today()}T12:00:00.000Z` });
    const pending = data.employees.find(e => e.id === 'active')!;
    expect(pending).toMatchObject({
      status: 'active', releaseStatus: 'pending', releaseReason: 'Mauvaise conduite pendant le service', releaseRequestedBy: manager.id,
    });
    expect(pending.departedOn).toBeUndefined();
    expect(() => applyCommand(data, {
      type: 'employee.depart', payload: { id: 'active', date: today(), reason: 'Seconde demande' },
    }, manager)).toThrow('déjà en attente');

    data = applyCommand(data, { type: 'employee.depart.approve', payload: { id: 'active' } }, admin, { uid: ids(), now: `${today()}T13:00:00.000Z` });
    expect(data.employees.find(e => e.id === 'active')).toMatchObject({
      status: 'departed', releaseStatus: 'approved', departedOn: today(),
      departureReason: 'Mauvaise conduite pendant le service', releaseDecidedBy: admin.id,
    });
    expect(data.employees.filter(e => e.status === 'active')).toHaveLength(0);
  });

  it('keeps an employee active when an administrator rejects a pending release', () => {
    let data = fixture();
    data.employees.push(employee('active'));
    data = applyCommand(data, {
      type: 'employee.depart', payload: { id: 'active', date: today(), reason: 'Mauvaise conduite signalée' },
    }, manager, { uid: ids(), now: `${today()}T12:00:00.000Z` });
    data = applyCommand(data, {
      type: 'employee.depart.reject', payload: { id: 'active', reason: 'Version à vérifier avec le gérant' },
    }, admin, { uid: ids(), now: `${today()}T13:00:00.000Z` });
    expect(data.employees.find(e => e.id === 'active')).toMatchObject({
      status: 'active', releaseStatus: 'rejected',
      releaseRejectionReason: 'Version à vérifier avec le gérant', releaseDecidedBy: admin.id,
    });
    expect(data.employees.filter(e => e.status === 'active')).toHaveLength(1);
  });

  it('blocks work and absence on the usual rest day and allows only the rest status', () => {
    const data = fixture();
    const date = today();
    data.employees.push(employee('server', { restDay: weekdayOf(date) }));
    expect(() => recordAttendance(data, date, [{ employeeId: 'server', status: 'worked' }], admin, ids(), `${date}T12:00:00.000Z`)).toThrow('Jour de repos bloquant');
    expect(() => recordAttendance(data, date, [{ employeeId: 'server', status: 'absent' }], admin, ids(), `${date}T12:00:00.000Z`)).toThrow('Jour de repos bloquant');
    recordAttendance(data, date, [{ employeeId: 'server', status: 'rest' }], admin, ids(), `${date}T12:00:00.000Z`);
    expect(data.attendance).toMatchObject([{ employeeId: 'server', date, status: 'rest' }]);
  });

  it('blocks sheet creation on the usual rest day', () => {
    const data = fixture();
    const date = today();
    data.employees.push(employee('server', { restDay: weekdayOf(date) }));
    data.products.push({
      id: 'bottle', name: 'Boisson', category: 'Locale', family: 'other', pack: 1, stock: 10,
      cost: 200, price: 500, threshold: 1, stockUnit: 'bottle',
    });
    expect(() => applyCommand(data, {
      type: 'sheet.create', payload: {
        id: 'rest-sheet', date, employeeId: 'server', mode: 'products',
        lines: [{ productId: 'bottle', received: 1, sold: 1, price: 500, cost: 200 }],
        cash: 500, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '',
        note: '', shortage: 0, status: 'validated', createdAt: '',
      },
    }, admin)).toThrow('Jour de repos bloquant');
  });

  it('lets an administrator correct an attendance record with a reason', () => {
    const data = fixture();
    data.employees.push(employee('active', { restDay: otherDay(today()) }));
    data.attendance = [attendance('row', 'active', today(), 'worked')];

    const corrected = applyCommand(data, {
      type: 'attendance.correct', payload: { id: 'row', status: 'absent', reason: 'Erreur de saisie corrigée' },
    }, admin, { uid: ids(), now: `${today()}T12:00:00.000Z` });

    expect(corrected.attendance?.[0]).toMatchObject({ status: 'absent', reason: 'Erreur de saisie corrigée' });
  });
});

function recordAttendanceForDate(data: Data, date: string, status: Attendance['status'], uid: () => string) {
  return recordAttendance(data, date, [{ employeeId: 'server', status }], admin, uid, `${date}T23:00:00.000Z`);
}

describe('daily attendance payroll deductions', () => {
  it('deducts exactly 1,000 for each daily absence', () => {
    const data = fixture();
    data.employees.push(employee('server'));
    data.attendance = [
      attendance('daily-absence-one', 'server', '2026-03-03', 'absent'),
      attendance('daily-absence-two', 'server', '2026-03-04', 'absent'),
    ];

    const result = calculatePeriod(data, marchPeriod());

    expect(result).toMatchObject({
      base: 28000, daysWorked: 29, unpaidDays: 2,
      dailyAbsenceDays: 2, dailyAbsenceAmount: 2000, net: 28000,
    });
  });

  it('counts overlapping daily absence, unpaid absence, and suspension as one unpaid day', () => {
    const data = fixture();
    data.employees.push(employee('server'));
    data.absences = [{ id: 'unpaid', employeeId: 'server', startsOn: '2026-03-03', endsOn: '2026-03-03', reason: 'Absence autorisée non rémunérée' }];
    data.punishments = [{
      id: 'suspension', employeeId: 'server', date: '2026-03-03', month: '2026-03', kind: 'suspension',
      startsOn: '2026-03-03', endsOn: '2026-03-03', amount: 0, reason: 'Mise à pied validée', status: 'validated',
      author: admin.id, createdAt: '2026-03-01T12:00:00.000Z',
    }];
    data.attendance = [attendance('daily-absence', 'server', '2026-03-03', 'absent')];

    const result = calculatePeriod(data, marchPeriod());

    expect(result).toMatchObject({
      base: 29000, daysWorked: 30, unpaidDays: 1, suspensionDays: 1,
      dailyAbsenceDays: 0, dailyAbsenceAmount: 0, net: 29000,
    });
  });
});

function marchPeriod(): PayPeriod {
  return {
    id: 'march', employeeId: 'server', month: '2026-03', startsOn: '2026-03-01', endsOn: '2026-03-31',
    scheduledOn: '2026-04-05', delayDays: 5, status: 'open', monthlySalary: 30000, base: 0, bonus: 0,
    daysWorked: 0, unpaidDays: 0, suspensionDays: 0, deductions: 0, adjustments: 0, net: 0,
    reservations: [], adjustmentIds: [],
  };
}

describe('manager family allocation and stock accounting', () => {
  it('requires the family allocations to sum to the manager merchandise balance', () => {
    const data = fixture();
    data.managerLedger.push({
      id: 'initial', managerId: manager.id, date: today(), kind: 'entrust', merchandiseDelta: 26000,
      cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Solde initial à répartir',
    });
    const allocation = { id: 'allocation', managerId: manager.id, date: today(), expected: 26000, sobebra: 21000, other: 5000, note: 'Répartition du solde initial' };

    expect(() => applyCommand(data, { type: 'manager.allocate', payload: { ...allocation, other: 4999 } }, admin)).toThrow('répartition ne correspond pas');

    const allocated = applyCommand(data, { type: 'manager.allocate', payload: allocation }, admin);
    expect(managerFamilyBalance(allocated, manager.id)).toMatchObject({
      merchandise: 26000, sobebra: 21000, other: 5000, unallocated: 0,
    });
  });

  it('tracks entrusted and issued merchandise separately by family without corrupting physical stock', () => {
    const data = fixture();
    data.employees.push(employee('server', { restDay: otherDay(today()) }));
    const sobebra: Product = {
      id: 'beer', name: 'Bière', category: 'Locale', family: 'sobebra', pack: 24, stock: 100,
      cost: 500, price: 1000, casePrice: 18000, threshold: 10, stockUnit: 'bottle',
    };
    const other: Product = {
      id: 'water', name: 'Eau', category: 'Sans alcool', family: 'other', pack: 1, stock: 50,
      cost: 200, price: 500, threshold: 10, stockUnit: 'bottle',
    };
    data.products.push(sobebra, other);

    const entrusted = applyCommand(data, {
      type: 'manager.entrust', payload: {
        id: 'entrust', managerId: manager.id, date: today(), note: 'Remise de produits mixtes',
        lines: [{ productId: sobebra.id, quantity: 27 }, { productId: other.id, quantity: 10 }],
      },
    }, admin);
    expect(entrusted.managerLedger[0]).toMatchObject({ merchandiseDelta: 26000, sobebraDelta: 21000, otherDelta: 5000 });
    expect(managerFamilyBalance(entrusted, manager.id)).toMatchObject({ merchandise: 26000, sobebra: 21000, other: 5000, unallocated: 0 });
    expect(entrusted.products.map(product => product.stock)).toEqual([100, 50]);

    const issued = applyCommand(entrusted, {
      type: 'sheet.issue', payload: {
        id: 'take', date: today(), employeeId: 'server', merchandiseValue: 10000, sobebraValue: 7000, otherValue: 3000,
      },
    }, manager);

    expect(issued.sheets[0]).toMatchObject({ mode: 'amount', merchandiseValue: 10000 });
    expect(issued.managerLedger.at(-1)).toMatchObject({ merchandiseDelta: -10000, sobebraDelta: -7000, otherDelta: -3000 });
    expect(managerFamilyBalance(issued, manager.id)).toMatchObject({
      merchandise: 16000, sobebra: 14000, other: 2000, unallocated: 0,
      pending: 10000, pendingCount: 1, accountable: 16000, accountableSobebra: 14000, accountableOther: 2000,
    });
    expect(issued.products.map(product => product.stock)).toEqual([100, 50]);
  });
});
