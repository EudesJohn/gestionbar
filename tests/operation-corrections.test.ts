import { describe, expect, it } from 'vitest';
import { applyCommand } from '../src/lib/domain';
import { emptyData } from '../src/lib/seed';
import { CORRECTION_WINDOW_MS, operationExpired } from '../src/lib/operation-corrections';
import type { Command, Data, Profile } from '../src/types';

const admin: Profile = {id:'admin',name:'Admin',role:'admin'};
const createdAt = '2026-01-10T10:00:00.000Z';
let sequence = 0;
function apply(data: Data, command: Command, now = createdAt) { return applyCommand(data,command,admin,{now,uid:()=>`id-${sequence++}`}); }
function fixture() { const data = emptyData();data.correctionVersion=1;data.operations=[];data.employees=[{id:'employee',name:'Grâce',hiredOn:'2025-01-01',salary:30000,status:'active',phone:'',sponsor:'',restDay:0,color:'#ddd'}]; return data; }

describe('local five-hour correction behavior',()=>{
  it('accepts a correction before the boundary and never restarts its deadline',()=>{
    const input = {id:'debt',employeeId:'employee',date:'2026-01-10',kind:'advance' as const,amount:1000,balance:1000,note:'Avance réelle'};
    const original = apply(fixture(),{type:'debt.create',payload:input}); const row=original.operations![0];
    const corrected = apply(original,{type:'operation.edit',payload:{id:row.id,version:1,reason:'Montant corrigé',payload:{...input,amount:2000}}},'2026-01-10T14:59:59.999Z');
    expect(corrected.debts[0]).toMatchObject({amount:2000,balance:2000});
    expect(corrected.operations![0]).toMatchObject({createdAt,version:2});
    expect(()=>apply(corrected,{type:'operation.delete',payload:{id:row.id,version:2,reason:'Erreur confirmée'}},'2026-01-10T15:00:00.000Z')).toThrow('5 heures');
  });
  it('removes the economic effects while retaining the original command and reason',()=>{
    const saved=apply(fixture(),{type:'debt.create',payload:{id:'debt',employeeId:'employee',date:'2026-01-10',kind:'advance',amount:1000,balance:1000,note:'Avance réelle'}});
    const row=saved.operations![0];
    const deleted=apply(saved,{type:'operation.delete',payload:{id:row.id,version:1,reason:'Doublon de saisie'}});
    expect(deleted.debts).toEqual([]);expect(deleted.operations![0]).toMatchObject({deleted:true,revisions:[{reason:'Doublon de saisie',after:null}]});
  });
  it('replays repayments and rejects inconsistent corrections without mutating the source',()=>{
    let data=apply(fixture(),{type:'debt.create',payload:{id:'debt',employeeId:'employee',date:'2026-01-10',kind:'advance',amount:3000,balance:3000,note:'Avance réelle'}});
    const original=data.operations![0];
    data=apply(data,{type:'debt.settle',payload:{id:'debt',date:'2026-01-10',amount:2000,method:'cash',note:'Remboursement'}});
    const before=structuredClone(data);
    expect(()=>apply(data,{type:'operation.edit',payload:{id:original.id,version:1,reason:'Montant corrigé',payload:{...original.command.payload,amount:1000}}})).toThrow('opération liée');
    expect(data).toEqual(before);
  });
  it('treats the exact boundary and missing timestamps as locked',()=>{
    const start=Date.parse(createdAt);expect(operationExpired({createdAt},start+CORRECTION_WINDOW_MS-1)).toBe(false);
    expect(operationExpired({createdAt},start+CORRECTION_WINDOW_MS)).toBe(true);expect(operationExpired({createdAt:''})).toBe(true);
  });
});
