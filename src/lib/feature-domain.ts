import type { Command, Data, PayPeriod, PayslipSnapshot, Profile } from '../types';
import { calculatePeriod, effectiveNet, inventoryPreview, lineAmount, newPayPeriod, nextPayMonth, paidAmount } from './business';
import { today } from './format';
import { approvedEmployee, assertDailyAttendance } from './attendance';

const assert: (condition:unknown,message:string)=>asserts condition = (condition,message)=>{if(!condition)throw new Error(message);};
const nat=(v:number,max=1_000_000_000)=>assert(Number.isSafeInteger(v)&&v>=0&&v<=max,'Indiquez un entier positif ou nul.');
const date=(v:string)=>assert(/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v,'Date invalide.');
export function savePayslip(data:Data,p:PayPeriod,profile:Profile,uid:()=>string,now:string,reason:string) {
  const employee=data.employees.find(e=>e.id===p.employeeId)!;
  const payments=(data.salaryPayments||[]).filter(s=>s.periodId===p.id);const paid=paidAmount(data,p),net=effectiveNet(data,p);
  const sheets=data.sheets.filter(s=>s.employeeId===p.employeeId&&s.status==='validated'&&s.date>=p.startsOn&&s.date<=p.endsOn);
  const snapshot:PayslipSnapshot={organization:{barName:data.settings.barName,location:data.settings.location},employee:structuredClone({...employee,salary:p.monthlySalary}),period:structuredClone(p),effectiveNet:net,paid,remaining:Math.max(0,net-paid),actualPaidOn:payments.map(s=>s.date).sort().at(-1),payments:structuredClone(payments),
    sales:sheets.reduce((s,a)=>s+(a.mode==='amount'?a.merchandiseValue||0:a.lines.reduce((v,l)=>v+lineAmount(l),0)),0),cash:sheets.reduce((s,a)=>s+a.cash,0),momo:sheets.reduce((s,a)=>s+a.momo,0),
    debts:structuredClone(data.debts.filter(d=>d.employeeId===p.employeeId&&d.balance>0)),
    paidHistory:[...data.payrolls.filter(x=>x.employeeId===p.employeeId).map(x=>({period:x.month,amount:x.net,date:x.paidOn})),...(data.payPeriods||[]).filter(x=>x.id!==p.id&&x.employeeId===p.employeeId&&paidAmount(data,x)>0).map(x=>({period:x.month,amount:paidAmount(data,x),date:(data.salaryPayments||[]).filter(a=>a.periodId===x.id).map(a=>a.date).sort().at(-1)!}))],
    corrections:structuredClone((data.payCorrections||[]).filter(c=>c.periodId===p.id)),adjustmentDetails:structuredClone((data.payAdjustments||[]).filter(a=>p.adjustmentIds.includes(a.id))),attendance:(data.attendance||[]).filter(a=>a.employeeId===p.employeeId&&a.date>=p.startsOn&&a.date<=p.endsOn).map(a=>({date:a.date,status:a.status,...(a.reason?{reason:a.reason}:{})})),punishments:structuredClone((data.punishments||[]).filter(u=>u.employeeId===p.employeeId&&u.status==='validated'&&(u.month===p.month||(u.kind==='suspension'&&u.startsOn!<=p.endsOn&&u.endsOn!>=p.startsOn))))};
  data.payslips||=[];const previous=data.payslips.filter(s=>s.periodId===p.id).at(-1);
  const id=uid();data.payslips.push({id,number:`${data.pendingOperations?'PROVISOIRE-':'DEMO-'}${id}`,periodId:p.id,previousSlipId:previous?.id,reason,createdAt:now,snapshot});
  void profile;
}
function settleReservations(data:Data,p:PayPeriod,uid:()=>string) {
  for(const r of p.reservations){const amount=r.amount-r.repaidExternally-r.settled;if(amount>0){const d=data.debts.find(d=>d.id===r.debtId)!;assert(d.balance>=amount,'Solde de dette incohérent.');d.balance-=amount;r.settled+=amount;data.settlements.push({id:uid(),debtId:d.id,amount,date:today(),method:'payroll',note:`Retenue de la période ${p.month}`});}}
}
// Preview only. PostgreSQL rechecks permissions and recomputes all amounts on synchronization.
export function applyFeatureCommand(data:Data,c:Command,profile:Profile,uid:()=>string,now:string):boolean {
  const eById=(id:string)=>{const e=data.employees.find(x=>x.id===id);assert(e,'Serveuse introuvable.');return e;};
  const pById=(id:string)=>{const p=(data.payPeriods||[]).find(x=>x.id===id);assert(p,'Période introuvable.');return p;};
  const adjustment=(employeeId:string,month:string,amount:number,reason:string,sourceId:string,originPeriodId:string)=>{if(amount){data.payAdjustments||=[];data.payAdjustments.push({id:uid(),employeeId,month,amount,reason,sourceId,originPeriodId});}};
  switch(c.type){
    case 'product.update':{
      const p=data.products.find(p=>p.id===c.payload.id);assert(p,'Produit introuvable.');const x={...c.payload,name:c.payload.name.trim()};nat(x.price);nat(x.cost);nat(x.pack,1000);nat(x.threshold);assert(Array.from(x.name).length>=2&&Array.from(x.name).length<=150,'Indiquez un nom de produit de 2 à 150 caractères.');assert(x.price>0&&x.pack>0,'Prix et conditionnement obligatoires.');assert(!data.products.some(q=>q.id!==p.id&&q.name.toLowerCase()===x.name.toLowerCase()),'Ce produit existe déjà.');
      x.priceQuantity ??= p.priceQuantity ?? 1; nat(x.priceQuantity,1000);assert(x.priceQuantity>0,'La quantité du tarif doit être comprise entre 1 et 1 000.');
      assert(x.family==='sobebra'||x.family==='other','Famille invalide.');if(x.family==='sobebra'){nat(x.casePrice||0,1_000_000_000_000);assert((x.casePrice||0)>0,'Prix casier obligatoire.');}
      Object.assign(p,{...x,stock:p.stock,reserveStock:p.reserveStock,stockUnit:'bottle',pack:x.family==='other'?1:x.pack,casePrice:x.family==='other'?undefined:x.casePrice});return true;
    }
    case 'inventory.record':{
      const x=c.payload;date(x.date);assert(x.date<=today(),'La date ne peut pas être dans le futur.');assert(x.note.trim().length>=3&&x.lines.length>0&&x.lines.length<=100,'Comptage et motif obligatoires.');assert(new Set(x.lines.map(l=>l.productId)).size===x.lines.length,'Un produit apparaît plusieurs fois.');
      const lines=x.lines.map(l=>{const p=data.products.find(p=>p.id===l.productId);assert(p,'Produit introuvable.');nat(l.actual);const line=inventoryPreview(data,p,l.actual);assert(x.date>=line.openingAt.slice(0,10),`Ce comptage est daté avant le précédent inventaire du ${new Date(`${line.openingAt.slice(0,10)}T12:00:00`).toLocaleDateString('fr-FR',{day:'numeric',month:'long',year:'numeric'})}. Choisissez cette date ou une date après, puis réessayez.`);
        if(x.kind==='initial'){assert(!data.inventories?.some(i=>i.kind==='initial'&&!data.stockReversals?.some(r=>r.inventoryId===i.id)&&i.lines.some(z=>z.productId===p.id)),'Stock initial déjà compté.');Object.assign(line,{opening:l.actual,supplies:0,losses:0,consignmentWithdrawals:0,sold:0,declared:0,gap:0});}else{assert(l.actual>=(line.consigned||0),'Le comptage est inférieur aux boissons consignées encore présentes au comptoir : comptez-les aussi, elles sont physiquement là.');assert(line.sold>=0,'Le comptage dépasse le stock initial et les entrées. Vérifiez les approvisionnements.');}
        line.previousStock=p.stock;line.baselineQuantity=data.inventoryBaselines?.find(b=>b.productId===p.id)?.quantity??p.stock;
        data.movements.push({id:uid(),date:x.date,productId:p.id,quantity:l.actual-p.stock,type:'inventory',note:x.note,recordedAt:now});p.stock=l.actual;
        data.inventoryBaselines||=[];data.inventoryBaselines=data.inventoryBaselines.filter(b=>b.productId!==p.id).concat({productId:p.id,quantity:l.actual,at:now});return line;
      });data.inventories||=[];data.inventories.push({...x,createdAt:now,lines});return true;
    }
    case 'stock.receipt.reverse':case 'inventory.reverse':{
      assert(c.payload.reason.trim().length>=5,'Motif détaillé obligatoire.');data.stockReversals||=[];
      if(c.type==='stock.receipt.reverse'){
        const r=data.stockReceipts?.find(r=>r.id===c.payload.id);assert(r,'Livraison introuvable.');assert(!data.stockReversals.some(x=>x.receiptId===r.id),'Livraison déjà annulée.');const baseline=data.inventoryBaselines?.find(b=>b.productId===r.productId);assert(!baseline||r.createdAt>baseline.at,'Livraison déjà incluse dans un comptage.');const p=data.products.find(p=>p.id===r.productId)!;assert(p.stock>=r.quantity,'Stock insuffisant pour inverser cette livraison.');p.stock-=r.quantity;data.movements.push({id:uid(),date:today(),productId:p.id,quantity:-r.quantity,type:'supply',note:`Écriture inverse livraison : ${c.payload.reason}`,recordedAt:now});data.stockReversals.push({id:uid(),receiptId:r.id,reason:c.payload.reason,date:today()});
      }else{const i=data.inventories?.find(i=>i.id===c.payload.id);assert(i,'Inventaire introuvable.');assert(!data.stockReversals.some(r=>r.inventoryId===i.id),'Inventaire déjà annulé.');for(const l of i.lines){const p=data.products.find(p=>p.id===l.productId)!;const b=data.inventoryBaselines?.find(b=>b.productId===p.id);assert(b&&b.at===i.createdAt,'Annulez les comptages plus récents avant celui-ci.');const delta=(l.previousStock??l.opening+l.supplies-l.declared)-l.counted;assert(p.stock+delta>=0,'Stock insuffisant pour inverser ce comptage.');p.stock+=delta;data.movements.push({id:uid(),productId:p.id,quantity:delta,type:'reversal',note:`Écriture inverse inventaire : ${c.payload.reason}`,date:today(),recordedAt:now});b.quantity=l.baselineQuantity??l.opening;b.at=l.openingAt;}data.stockReversals.push({id:uid(),inventoryId:i.id,reason:c.payload.reason,date:today()});}return true;
    }
    case 'punishment.propose':{
      const x=c.payload;eById(x.employeeId);date(x.date);assert(x.date<=today(),'Date future interdite.');nat(x.amount);assert(x.reason.trim().length>=3&&/^\d{4}-(0[1-9]|1[0-2])$/.test(x.month),'Motif et mois obligatoires.');assert(['warning','fine','suspension'].includes(x.kind),'Type invalide.');assert(x.kind==='fine'?x.amount>0:x.amount===0,'Montant nul requis hors amende.');
      if(x.kind==='suspension'){date(x.startsOn||'');date(x.endsOn||'');assert(x.endsOn!>=x.startsOn!,'Dates de mise à pied incohérentes.');}
      data.punishments||=[];assert(!data.punishments.some(u=>u.id===x.id),'Punition déjà enregistrée.');data.punishments.push({...x,status:'proposed',author:profile.id,createdAt:now});return true;
    }
    case 'punishment.validate':{
      const u=data.punishments?.find(u=>u.id===c.payload.id);assert(u&&u.status==='proposed','Punition absente ou déjà traitée.');assert(!data.payPeriods?.some(p=>p.employeeId===u.employeeId&&p.status==='closed'&&(p.month===u.month||(u.kind==='suspension'&&p.startsOn<=u.endsOn!&&p.endsOn>=u.startsOn!))),'Période déjà clôturée.');
      u.status='validated';u.validatedBy=profile.id;u.validatedAt=now;
      if(u.kind==='fine'){u.debtId=uid();data.debts.push({id:u.debtId,employeeId:u.employeeId,date:`${u.month}-01`,kind:'other',amount:u.amount,balance:u.amount,note:`Amende validée : ${u.reason}`});}return true;
    }
    case 'punishment.cancel':{
      const u=data.punishments?.find(u=>u.id===c.payload.id);assert(u&&u.status!=='cancelled'&&c.payload.reason.trim().length>=5,'Punition absente, annulée ou motif insuffisant.');
      if(u.debtId){for(const p of data.payPeriods||[]){const r=p.reservations.find(r=>r.debtId===u.debtId);if(r){adjustment(u.employeeId,nextPayMonth(data,u.employeeId,p.month),r.amount-r.repaidExternally-(r.recoveredAfterPayment||0),`Amende annulée : ${u.reason}`,uid(),p.id);r.repaidExternally=r.amount-r.settled;r.recoveredAfterPayment=r.settled;}}const d=data.debts.find(d=>d.id===u.debtId)!;if(d.balance){data.settlements.push({id:uid(),debtId:d.id,amount:d.balance,date:today(),method:'reversal',note:c.payload.reason});d.balance=0;}}
      if(u.kind==='suspension'&&u.status==='validated'){for(const p of data.payPeriods||[]){if(p.employeeId===u.employeeId&&p.status==='closed'&&p.startsOn<=u.endsOn!&&p.endsOn>=u.startsOn!){const before=calculatePeriod(data,p).base;u.status='cancelled';const after=calculatePeriod(data,p).base;u.status='validated';adjustment(u.employeeId,nextPayMonth(data,u.employeeId,p.month),Math.max(0,after-before),`Mise à pied annulée : ${u.reason}`,uid(),p.id);}}}
      u.status='cancelled';u.cancellationReason=c.payload.reason;u.cancelledBy=profile.id;u.cancelledAt=now;return true;
    }
    case 'employee.pay-delay':{const x=c.payload;if(x.days!==null)nat(x.days,90);eById(x.id).paymentDelayDays=x.days;return true;}
    case 'absence.create':{const x=c.payload;eById(x.employeeId);date(x.startsOn);date(x.endsOn);assert(x.endsOn>=x.startsOn&&x.reason.trim().length>=3,'Dates ou motif invalides.');assert(!data.payPeriods?.some(p=>p.employeeId===x.employeeId&&p.status==='closed'&&p.startsOn<=x.endsOn&&p.endsOn>=x.startsOn),'Période déjà clôturée.');data.absences||=[];data.absences.push(x);return true;}
    case 'payroll.open':{
      const x=c.payload,e=eById(x.employeeId);assert(approvedEmployee(e),'Cette embauche attend l’approbation de l’administrateur.');assert(x.month<=today().slice(0,7)&&e.salary>0,'Mois invalide ou salaire manquant.');assert(!data.payrolls.some(p=>p.employeeId===e.id&&p.month===x.month)&&!data.payPeriods?.some(p=>p.employeeId===e.id&&p.month===x.month),'Période déjà enregistrée.');data.payPeriods||=[];data.payPeriods.push(newPayPeriod(data,e,x.month,x.id));return true;
    }
    case 'payroll.close':{
      const p=pById(c.payload.id);nat(c.payload.bonus);assert(p.status==='open'&&p.endsOn<today(),'Période absente, déjà clôturée ou encore en cours.');assertDailyAttendance(data,p.endsOn,p.employeeId);Object.assign(p,calculatePeriod(data,p,c.payload.bonus),{status:'closed',closedAt:now});if(!p.net)settleReservations(data,p,uid);savePayslip(data,p,profile,uid,now,'Validation de la période');return true;
    }
    case 'payroll.payment':{
      const x=c.payload,p=pById(x.periodId);date(x.date);nat(x.amount);assert(p.status==='closed','Clôturez d’abord la période.');assert(x.date>=p.scheduledOn&&x.date<=today(),'Respectez la date de paiement prévue.');assert(x.amount>0&&x.amount<=effectiveNet(data,p)-paidAmount(data,p),'Le versement dépasse le reste dû.');assert(x.method==='cash'||x.method==='momo','Mode invalide.');data.salaryPayments||=[];data.salaryPayments.push({...x,author:profile.id});if(paidAmount(data,p)===effectiveNet(data,p))settleReservations(data,p,uid);savePayslip(data,p,profile,uid,now,`Paiement ${x.amount} FCFA`);return true;
    }
    case 'payroll.correct':{
      const x=c.payload,p=pById(x.id);nat(x.net);assert(p.status==='closed'&&x.reason.trim().length>=5,'Période validée et motif détaillé obligatoires.');assert(x.net>=paidAmount(data,p),'Net inférieur aux versements déjà effectués.');const previous=data.payslips?.filter(s=>s.periodId===p.id).at(-1);assert(previous,'Bulletin introuvable.');data.payCorrections||=[];data.payCorrections.push({id:uid(),periodId:p.id,previousSlipId:previous.id,reversalAmount:-effectiveNet(data,p),replacementAmount:x.net,reason:x.reason,createdAt:now});if(x.net===paidAmount(data,p))settleReservations(data,p,uid);savePayslip(data,p,profile,uid,now,x.reason);return true;
    }
    default:return false;
  }
}
export function regularizeRepayment(data:Data,debtId:string,amount:number,uid:()=>string){
  const debt=data.debts.find(d=>d.id===debtId)!;const reservations=(data.payPeriods||[]).flatMap(p=>p.reservations.filter(r=>r.debtId===debtId).map(r=>({p,r})));
  const held=reservations.reduce((s,{r})=>s+r.amount-r.repaidExternally-r.settled,0);let external=Math.max(0,amount-Math.max(0,debt.balance-held));
  for(const {p,r} of reservations){const value=Math.min(external,r.amount-r.repaidExternally-r.settled);if(value>0){r.repaidExternally+=value;external-=value;data.payAdjustments||=[];data.payAdjustments.push({id:uid(),employeeId:debt.employeeId,month:nextPayMonth(data,debt.employeeId,p.month),amount:value,reason:`Dette remboursée après clôture : ${debt.note}`,sourceId:uid(),originPeriodId:p.id});}}
}
export function recoverPayrollDebt(data:Data,debtId:string,amount:number,date:string,method:'cash'|'momo',note:string,uid:()=>string){
 const debt=data.debts.find(d=>d.id===debtId)!;let remaining=amount;
 for(const p of data.payPeriods||[]){for(const r of p.reservations.filter(r=>r.debtId===debtId)){const value=Math.min(remaining,r.settled-(r.recoveredAfterPayment||0));if(value>0){r.recoveredAfterPayment=(r.recoveredAfterPayment||0)+value;remaining-=value;data.debtRecoveries||=[];data.debtRecoveries.push({id:uid(),debtId,periodId:p.id,amount:value,date,method,note});data.payAdjustments||=[];data.payAdjustments.push({id:uid(),employeeId:debt.employeeId,month:nextPayMonth(data,debt.employeeId,p.month),amount:value,reason:`Remboursement après retenue sur salaire : ${debt.note}`,sourceId:uid(),originPeriodId:p.id});}}}
 assert(remaining===0,'Ce remboursement dépasse les retenues déjà effectuées.');
}
