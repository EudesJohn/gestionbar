export interface ProductExportRow {name:string;family:string;units:number;sales:number;gain:number}
export async function exportProductStatistics(rows:ProductExportRow[],format:'pdf'|'xlsx',options:{from:string;to:string;family:string;source:string;provisional:boolean}){
 const {from,to,family,source,provisional}=options;
 const origin=source==='inventory'?'Comptages physiques, à la date du comptage':'Ventes déclarées dans les fiches détaillées';
 const total=rows.reduce((s,r)=>({units:s.units+r.units,sales:s.sales+r.sales,gain:s.gain+r.gain}),{units:0,sales:0,gain:0});
 const name=`ventes-produits-${source}-${from}_${to}`;
 if(format==='xlsx'){
  const {Workbook}=await import('exceljs');const book=new Workbook();const ws=book.addWorksheet('Ventes et gains');
  ws.columns=[{header:'Produit',key:'name',width:28},{header:'Famille',key:'family',width:20},{header:'Bouteilles / unités',key:'units',width:22},{header:'Ventes (FCFA)',key:'sales',width:22},{header:'Gain (FCFA)',key:'gain',width:22}];
  rows.forEach(r=>ws.addRow({...r,family:r.family==='sobebra'?'Sobebra':'Autres produits'}));ws.addRow({name:'TOTAL',...total});ws.getRow(1).font={bold:true};
  const notes=book.addWorksheet('Lecture');notes.getColumn(1).width=110;notes.addRow([`Du ${from} au ${to}`]);notes.addRow([origin]);notes.addRow([`Famille : ${family==='all'?'Toutes':family==='sobebra'?'Sobebra':'Autres produits'}`]);notes.addRow([provisional?'PROVISOIRE — opérations locales en attente.':'Données validées. Montants entiers en FCFA.']);notes.addRow(['Les fiches globales historiques ne fournissent pas de quantités ni de gains par produit.']);if(source==='inventory')notes.addRow(['Les quantités couvrent l’intervalle depuis le comptage précédent et ne s’ajoutent pas aux ventes déclarées.']);
  const a=document.createElement('a');const url=URL.createObjectURL(new Blob([await book.xlsx.writeBuffer() as BlobPart]));a.href=url;a.download=`${name}.xlsx`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }else{
  const {jsPDF}=await import('jspdf');const {default:autoTable}=await import('jspdf-autotable');const pdf=new jsPDF();pdf.setFontSize(16);pdf.text('Ventes et gains par produit',14,20);pdf.setFontSize(9);
  pdf.text(`${from} au ${to} | ${family==='all'?'Toutes les familles':family==='sobebra'?'Sobebra':'Autres produits'} | FCFA`,14,28);pdf.text(origin,14,35);pdf.text(provisional?'PROVISOIRE - opérations à synchroniser':'Données validées',14,41);
  autoTable(pdf,{startY:48,head:[['Produit','Quantité','Ventes FCFA','Gain FCFA']],body:rows.map(r=>[r.name,r.units,r.sales,r.gain]),foot:[['TOTAL',total.units,total.sales,total.gain]],headStyles:{fillColor:[20,61,50]}});pdf.save(`${name}.pdf`);
 }
}
