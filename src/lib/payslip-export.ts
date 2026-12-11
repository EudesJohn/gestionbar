import type { Payslip } from '../types';
import { dateLabel,fcfa } from './format';

export async function payslipPdf(slip:Payslip,barName:string,provisional=false){
  const {jsPDF}=await import('jspdf');const {default:autoTable}=await import('jspdf-autotable');const pdf=new jsPDF({format:'a4',unit:'mm'});const s=slip.snapshot,p=s.period;
  const text=(v:unknown)=>String(v??'').replace(/[\u202f\u00a0]/g,' ');
  pdf.setTextColor('#143d32');pdf.setFontSize(19);pdf.text(text(s.organization?.barName||barName),15,18);pdf.setFontSize(13);pdf.text('Fiche de paie',15,27);pdf.setFontSize(9);
  pdf.text(text(`${slip.archived?'ARCHIVE AVANT CORRECTION — ':''}${provisional?'PROVISOIRE — ':''}${slip.number}`),15,34);pdf.text(text(`${s.employee.name} | Embauche : ${dateLabel(s.employee.hiredOn)}`),15,42);
  pdf.text(text(`Travail : ${dateLabel(p.startsOn)} au ${dateLabel(p.endsOn)}`),15,48);pdf.text(text(`À payer le ${dateLabel(p.scheduledOn)} | Paiement réel : ${s.actualPaidOn?dateLabel(s.actualPaidOn):'Non effectué'}`),15,54);
  const rows:(string|number)[][]=[['Salaire mensuel de référence',fcfa(p.monthlySalary)],['Jours travaillés',p.daysWorked],['Jours non rémunérés (dont mise à pied)',`${p.unpaidDays} (dont ${p.suspensionDays})`],['Salaire de la période',fcfa(p.base)],['Ventes déclarées de la période',fcfa(s.sales)],['Cash / Momo de la période',`${fcfa(s.cash)} / ${fcfa(s.momo)}`]];
  if (p.dailyAbsenceDays) rows.push([`N’a pas travaillé : ${p.dailyAbsenceDays} jour(s) × 1 000 FCFA (déjà déduit du salaire de période)`, fcfa(p.dailyAbsenceAmount || 0)]);
  for(const [kind,label] of [['shortage','Manquants'],['credit','Retenues clients historiques'],['fine','Punitions validées'],['advance','Avances'],['other','Autres dettes']] as const)if(kind!=='credit'||p.reservations.some(r=>r.kind==='credit'))rows.push([label,`- ${fcfa(p.reservations.filter(r=>r.kind===kind).reduce((v,r)=>v+r.amount,0))}`]);
  rows.push(['Prime',fcfa(p.bonus)],['Régularisations des périodes précédentes',fcfa(p.adjustments)],['Net validé',fcfa(s.effectiveNet)],['Déjà versé',fcfa(s.paid)],['Reste dû',fcfa(s.remaining)]);
  autoTable(pdf,{startY:60,head:[['Désignation','Montant / quantité']],body:rows.map(r=>r.map(text)),theme:'striped',headStyles:{fillColor:[20,61,50]},styles:{fontSize:9,cellPadding:2},margin:{left:15,right:15}});
  const nextY=()=>((pdf as unknown as {lastAutoTable:{finalY:number}}).lastAutoTable.finalY+8);
  autoTable(pdf,{startY:nextY(),head:[['Périodes déjà payées / versements','Montant (FCFA)','Date']],body:s.paidHistory.length?s.paidHistory.map(h=>[h.period,text(fcfa(h.amount)),text(dateLabel(h.date))]):[['Aucun paiement antérieur','—','—']],styles:{fontSize:8,cellPadding:2},headStyles:{fillColor:[20,61,50]},margin:{left:15,right:15}});
  autoTable(pdf,{startY:nextY(),head:[['Dettes encore ouvertes à cette validation','Solde (FCFA)']],body:s.debts.length?s.debts.map(d=>[text(`${d.kind==='credit'?'Suivi client (hors salaire) : ':''}${d.note}`),text(fcfa(d.balance))]):[['Aucune dette ouverte','0 FCFA']],styles:{fontSize:8,cellPadding:2},headStyles:{fillColor:[20,61,50]},margin:{left:15,right:15}});
  const details=[...s.adjustmentDetails.map(a=>`${a.reason} : ${fcfa(a.amount)}`),...s.corrections.map(c=>`Correction : ${c.reason} | écriture inverse ${fcfa(c.reversalAmount)}, remplacement ${fcfa(c.replacementAmount)}`)];
  for(const u of s.punishments||[])details.push(`${{warning:'Avertissement',fine:'Amende',suspension:'Mise à pied'}[u.kind]} : ${u.reason} | ${fcfa(u.amount)}${u.startsOn?` | du ${dateLabel(u.startsOn)} au ${dateLabel(u.endsOn!)}`:''}`);
  if(details.length)autoTable(pdf,{startY:nextY(),head:[['Régularisations et corrections']],body:details.map(d=>[text(d)]),styles:{fontSize:8},headStyles:{fillColor:[20,61,50]},margin:{left:15,right:15}});
  let y=nextY();if(y>265){pdf.addPage();y=20;}pdf.setFontSize(10);pdf.text('Signature de la serveuse : ______________________________',15,y);pdf.setFontSize(8);pdf.text(text(`Validation ${dateLabel(slip.createdAt)}. ${slip.previousSlipId?'Cette fiche est liée à une version précédente.':'Original validé.'}`),15,y+8);
  const total=pdf.getNumberOfPages();for(let page=1;page<=total;page++){pdf.setPage(page);pdf.text(text(`${slip.number} | ${page} / ${total} | Montants entiers en FCFA`),15,290);}
  return pdf;
}
export async function downloadPayslip(slip:Payslip,barName:string,provisional=false){const pdf=await payslipPdf(slip,barName,provisional);pdf.save(`${provisional?'provisoire-':''}${slip.number.replace(/[^a-z0-9-]/gi,'-')}.pdf`);}
export async function sharePayslip(slip:Payslip,barName:string,provisional=false){
  const pdf=await payslipPdf(slip,barName,provisional);const file=new File([pdf.output('blob')],`${slip.number.replace(/[^a-z0-9-]/gi,'-')}.pdf`,{type:'application/pdf'});
  if(navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title:`Fiche de paie ${slip.number}`});return;}
  const link=`${window.location.origin}/?bulletin=${encodeURIComponent(slip.id)}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(`${barName} — Fiche ${slip.number}\n${slip.snapshot.employee.name}\nÀ payer le ${dateLabel(slip.snapshot.period.scheduledOn)}\n${provisional?'Aperçu provisoire.':`Accès avec un compte du bar : ${link}`}`)}`,'_blank','noopener,noreferrer');
  pdf.save(`${slip.number.replace(/[^a-z0-9-]/gi,'-')}.pdf`);
}
