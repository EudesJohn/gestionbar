import { describe, expect, it } from 'vitest';
import { creditProblems, managerStockProblems, problemForError, productLineProblem, synchronizationProblems } from '../src/lib/action-feedback';
import { emptyData } from '../src/lib/seed';
import { fcfa } from '../src/lib/format';

const manager = { id: 'admin', name: 'admin' };
function dataWithStock(total: number, sobebra = 0, other = 0) {
  const data = emptyData();
  data.managerLedger = [{ id: 'stock', managerId: manager.id, date: '2026-12-11', kind: 'entrust', merchandiseDelta: total, sobebraDelta: sobebra, otherDelta: other, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Stock réel' }];
  return data;
}

describe('action prerequisites and recovery', () => {
  it('reports insufficient and unallocated stock together using the selected account values', () => {
    const problems = managerStockProblems(dataWithStock(55080), manager, 60000, true, 1000);
    expect(problems.map(problem => problem.title)).toEqual(['Marchandise confiée insuffisante', 'Stock non réparti par famille']);
    expect(problems[0].reason).toContain(fcfa(55080));
    expect(problems[0].reason).toContain(fcfa(4920));
    expect(problems[1].reason).toContain('admin');
    expect(problems[1].action?.target).toEqual({ page: 'manager', managerId: 'admin', managerAction: 'allocate' });
  });

  it('checks each family even when the total stock is sufficient', () => {
    const data = dataWithStock(100000, 90000, 10000);
    const problems = managerStockProblems(data, manager, 50000, true, 20000);
    expect(problems.map(problem => problem.title)).toEqual(['Stock Autres produits insuffisant']);
    expect(managerStockProblems(data, manager, 50000, true, 10000)).toEqual([]);
  });

  it('preserves total-only stock checks before family accounting is enabled', () => {
    const data = dataWithStock(55080);
    expect(managerStockProblems(data, manager, 50000, true, undefined, false)).toEqual([]);
    expect(managerStockProblems(data, manager, 60000, true, undefined, false).map(problem => problem.title)).toEqual(['Marchandise confiée insuffisante']);
  });

  it('does not send a manager to an administrator-only action', () => {
    const problems = managerStockProblems(dataWithStock(55080), manager, 60000, false);
    for (const problem of problems) {
      expect(problem.action?.target).toEqual({ page: 'manager', managerId: 'admin' });
      expect(problem.steps.join(' ')).toContain('administrateur');
    }
    expect(creditProblems(false, 20, false)).toHaveLength(2);
    expect(creditProblems(false, 0, false)[0].action).toBeUndefined();
  });

  it('keeps network and session prerequisites distinct', () => {
    const problems = synchronizationProblems(false, true);
    expect(problems).toHaveLength(2);
    expect(problems[1].action?.target).toEqual({ reconnect: true });
    expect(synchronizationProblems(true, false)).toEqual([]);
  });

  it('explains an add-product click when every remaining product is out of stock', () => {
    const data = emptyData();
    data.products = [{ id: 'beer', name: 'Bière', category: 'Locale', pack: 24, price: 500, cost: 300, stock: 0, threshold: 10 }];
    expect(productLineProblem(data, [])?.action?.target).toEqual({ page: 'stock' });
    expect(productLineProblem(data, ['beer'])?.title).toBe('Produits déjà ajoutés');
  });

  it('explains stock server refusals without confusing them with cash reconciliation', () => {
    const problem = problemForError('Le total de la journée dépasse la marchandise confiée au gérant.', 'closure', true);
    expect(problem.steps.join(' ')).toContain('marchandises réellement confiées');
    expect(problem.steps.join(' ')).toContain('Remettre des saisies à zéro');
    expect(problem.action?.target).toEqual({ page: 'manager' });
    const unknown = problemForError('Motif métier inconnu', 'daily', false);
    expect(unknown.reason).toBe('Motif métier inconnu');
    expect(unknown.action).toBeUndefined();
  });
});
