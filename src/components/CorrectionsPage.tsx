import { useEffect, useState } from 'react';
import { History, Pencil, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import type { BusinessCommand, OperationRecord } from '../types';
import { commandLabels } from '../lib/offline';
import { canCorrectOperation, editableOperations, operationDeadline, operationExpired } from '../lib/operation-corrections';
import { dateLabel } from '../lib/format';
import { problemsOf, synchronizationProblems } from '../lib/action-feedback';
import type { ActionProblem } from '../lib/action-feedback';
import { Badge, Button, Empty, ErrorMessage, Field, FormFooter, Input, Modal, PageTitle, SearchInput, Select } from './ui';

type Payload = Record<string, unknown>;
const operationLabel = (type: BusinessCommand['type']) => commandLabels[type] || ({'attendance.record':'Présence quotidienne','manager.family.allocate':'Répartition du solde de marchandise'} as Record<string,string>)[type] || 'Opération';
const labels: Record<string, string> = {
  employeeId: 'Serveuse', managerId: 'Compte du gérant', productId: 'Produit', date: 'Date de l’opération', status: 'Situation',
  cash: 'Cash remis (FCFA)', momo: 'Momo remis (FCFA)', shortage: 'Manquant (FCFA)', amount: 'Montant (FCFA)',
  expense: 'Dépenses justifiées (FCFA)', expenseNote: 'Justification des dépenses', note: 'Observation / référence', reason: 'Motif de la saisie',
  credit: 'Crédit client (FCFA)', deposit: 'Dépôt historique (FCFA)', importedValue: 'Produits importés (FCFA)',
  quantity: 'Quantité', actual: 'Quantité comptée', merchandiseValue: 'Valeur des produits pris (FCFA)', sobebraValue: 'Sobebra pris (FCFA)', otherValue: 'Autres produits pris (FCFA)',
  other: 'Autres produits vendus (FCFA)', sobebra: 'Part Sobebra (FCFA)', expected: 'Solde attendu (FCFA)',
  supplier: 'Fournisseur', reference: 'Référence du bon', purchaseAmount: 'Achat total (FCFA)',
  client: 'Nom du client', clientName: 'Nom du client', paid: 'Paiement de la consignation', contact: 'Numéro du client', received: 'Quantité reçue', sold: 'Quantité vendue', casesSold: 'Dont casiers vendus',
  startsOn: 'Début', endsOn: 'Fin', month: 'Mois concerné', method: 'Mode de règlement', bonus: 'Prime (FCFA)', net: 'Net corrigé total (FCFA)', source: 'Source de la perte',
};
const arrays: Record<string, { label: string; fields: string[] }> = {
  clientCredits: { label: 'Dettes clients', fields: ['client','contact','amount'] },
  lines: { label: 'Produits', fields: ['productId','quantity','actual','received','sold','casesSold'] },
  productTotals: { label: 'Quantités vendues par produit', fields: ['productId','sold','casesSold'] },
  attendance: { label: 'Présences', fields: ['employeeId','status'] },
  collections: { label: 'Points par serveuse', fields: ['employeeId','managerId','cash','momo','expense','expenseNote','clientCredits'] },
};
const numeric = new Set(['cash','momo','shortage','amount','expense','credit','deposit','importedValue','quantity','actual','merchandiseValue','sobebraValue','otherValue','other','sobebra','expected','purchaseAmount','received','sold','casesSold','bonus','net']);

function deadlineProblem(operation: OperationRecord): ActionProblem {
  return { title: 'Délai de 5 heures dépassé', reason: `Cette saisie est verrouillée depuis le ${dateLabel(new Date(operationDeadline(operation)).toISOString(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.`, steps: ['La modification et la suppression ne sont plus autorisées, y compris pour l’administrateur. Consultez l’historique pour retrouver les données enregistrées.'] };
}
function subject(operation: OperationRecord, data: ReturnType<typeof useStore>['data']) {
  const p = operation.command.payload as Payload;
  return [data.employees.find(row => row.id === p.employeeId)?.name, data.products.find(row => row.id === p.productId)?.name, p.date || p.month, p.note || p.reason].filter(Boolean).join(' · ');
}

export function CorrectionsPage({ notify }: { notify: (message: string) => void }) {
  const { data, profile, profiles, demo, online, needsAuthentication, pending } = useStore();
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('all');
  const [selection, setSelection] = useState<{ id: string; mode: 'edit' | 'delete' } | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const all = (data.operations || []).filter(row => editableOperations.has(row.command.type));
  const rows = [...all].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).filter(row => (filter === 'all' || filter === 'deleted' ? filter === 'all' || row.deleted : !row.deleted && (filter === 'open' ? !operationExpired(row,now) : operationExpired(row,now))) && `${operationLabel(row.command.type)} ${subject(row,data)}`.toLowerCase().includes(query.toLowerCase()));
  const selected = all.find(row => row.id === selection?.id);
  const connectionProblems = demo ? [] : synchronizationProblems(online, needsAuthentication);
  const blockers = (row: OperationRecord) => problemsOf([
    operationExpired(row,now) && deadlineProblem(row),
    !canCorrectOperation(row,profile!) && { title: 'Correction non autorisée', reason: row.deleted ? 'Cette opération a déjà été supprimée des calculs.' : 'Cette opération ne peut pas être corrigée avec votre rôle.', steps: ['Consultez son historique ou demandez à son auteur habilité de la vérifier pendant le délai.'] },
    profile?.role === 'manager' && row.command.type === 'punishment.propose' && data.punishments?.some(punishment => punishment.id === (row.command.payload as { id: string }).id && punishment.status !== 'proposed') && { title: 'Punition déjà traitée', reason: 'La validation ou l’annulation a déjà été décidée.', steps: ['Demandez à l’administrateur de corriger cette punition pendant le délai de 5 heures.'] },
    ...connectionProblems,
    pending.length > 0 && { title: 'Synchronisation à terminer', reason: 'Des opérations attendent encore une confirmation.', steps: ['Synchronisez les opérations en attente avant de corriger une saisie.'], action: { label: 'Vérifier les opérations en attente', target: { modal: 'queue' } } },
  ]);
  return <>
    <PageTitle title="Corrections · 5 h" description="Modifiez ou supprimez une opération pendant les 5 heures suivant son enregistrement initial. Chaque correction reste dans l’historique." />
    <p className="correction-policy">Une modification ne repousse jamais l’heure limite. Les soldes et les opérations liées sont recalculés ensemble. Après 5 heures, les corrections sont verrouillées pour tous les comptes.</p>
    {data.correctionVersion !== 1 ? <Empty title="Corrections" text="Actualisez l’application ou reconnectez-vous pour continuer." /> : <section className="panel">
      <div className="list-toolbar"><Select aria-label="Disponibilité des corrections" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Toutes les opérations</option><option value="open">Encore modifiables</option><option value="locked">Verrouillées</option><option value="deleted">Supprimées</option></Select><SearchInput value={query} onChange={setQuery} placeholder="Rechercher une opération…" /></div>
      <div className="table-scroll"><table><thead><tr><th>Opération</th><th>Enregistrement initial</th><th>Heure limite</th><th>Statut / historique</th><th>Actions</th></tr></thead><tbody>{rows.map(row => {
        const locked = operationExpired(row,now); const author = profiles.find(account => account.id === row.author)?.name || (row.author === profile?.id ? profile.name : 'Autre utilisateur');
        return <tr key={row.id}><td><strong>{operationLabel(row.command.type)}</strong><small className="cell-note">{subject(row,data)}</small><small className="cell-note">{author}</small></td><td>{dateLabel(row.createdAt,{ day:'numeric',month:'short',hour:'2-digit',minute:'2-digit' })}</td><td>{dateLabel(new Date(operationDeadline(row)).toISOString(),{ day:'numeric',month:'short',hour:'2-digit',minute:'2-digit' })}</td><td><Badge tone={row.deleted ? 'gray' : locked ? 'orange' : 'green'}>{row.deleted ? 'Supprimée' : locked ? 'Verrouillée' : `${Math.max(1,Math.ceil((operationDeadline(row)-now)/60000))} min restantes`}</Badge>{row.revisions.length > 0 && <details className="correction-history"><summary><History size={14} />{row.revisions.length} correction(s)</summary>{row.revisions.map(revision => <div key={revision.version}><p>{dateLabel(revision.changedAt,{hour:'2-digit',minute:'2-digit'})} · {profiles.find(account=>account.id===revision.author)?.name || (revision.author===profile?.id?profile.name:'Autre utilisateur')} · {revision.after ? 'Modification' : 'Suppression'} : {revision.reason}</p><details><summary>Voir les valeurs avant et après</summary><strong>Avant</strong><RecordedValues payload={revision.before.payload as Payload} />{revision.after && <><strong>Après</strong><RecordedValues payload={revision.after.payload as Payload} /></>}</details></div>)}</details>}</td><td><div className="page-actions"><Button variant="secondary" icon={Pencil} blocked={blockers(row)} onClick={() => setSelection({id:row.id,mode:'edit'})}>Modifier</Button><Button variant="danger" icon={Trash2} blocked={blockers(row)} onClick={() => setSelection({id:row.id,mode:'delete'})}>Supprimer</Button></div></td></tr>;
      })}</tbody></table></div>
      {!rows.length && <Empty title="Aucune opération à afficher" text="Les nouvelles opérations apparaissent ici après leur enregistrement. Les écritures antérieures à l’activation conservent leur historique." />}
    </section>}
    {selected && selection && <OperationEditor key={selected.id} operation={selected} mode={selection.mode} close={() => setSelection(null)} notify={notify} />}
  </>;
}

function RecordedValues({payload}:{payload:Payload}) {
  const {data,profiles,profile}=useStore();
  return <dl className="recorded-values">{Object.entries(payload).filter(([key])=>key in labels || key in arrays || key==='kind').map(([key,value])=>{
    let text=String(value??'—');
    if(key==='employeeId')text=data.employees.find(row=>row.id===value)?.name||'Serveuse';
    if(key==='productId')text=data.products.find(row=>row.id===value)?.name||'Produit';
    if(key==='managerId')text=profiles.find(row=>row.id===value)?.name||(profile && profile.id===value?profile.name:'Gérant');
    if(key==='status')text=({worked:'A travaillé',rest:'Repos',absent:'N’a pas travaillé'} as Record<string,string>)[text]||text;
    if(key==='method')text=text==='cash'?'Cash':text==='momo'?'Mobile Money':text;
    if(key==='paid')text=value===true?'Déjà payée':'À payer au retrait';
    if(key==='kind')text=({fine:'Amende',warning:'Avertissement',suspension:'Mise à pied',advance:'Avance',credit:'Dette client',shortage:'Manquant',other:'Autre retenue',periodic:'Inventaire périodique',initial:'Inventaire de départ'} as Record<string,string>)[text]||text;
    return <div key={key}><dt>{arrays[key]?.label||labels[key]||'Nature'}</dt><dd>{Array.isArray(value)?value.map((row,index)=><RecordedValues key={index} payload={row as Payload}/>):text}</dd></div>;
  })}</dl>;
}

function OperationEditor({ operation, mode, close, notify }: { operation: OperationRecord; mode: 'edit' | 'delete'; close: () => void; notify: (message: string) => void }) {
  const { execute, busy: synchronizing } = useStore();
  const [payload,setPayload] = useState<Payload>(() => structuredClone(operation.command.payload) as Payload);
  const [reason,setReason] = useState(''),[error,setError] = useState(''),[busy,setBusy] = useState(false);
  const [version] = useState(operation.version);
  const [now,setNow] = useState(Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()),1000); return () => clearInterval(timer); },[]);
  return <Modal title={mode === 'edit' ? 'Modifier cette opération' : 'Supprimer cette opération'} description={operationLabel(operation.command.type)} wide onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true);setError('');
      try {
        await execute(mode === 'edit' ? {type:'operation.edit',payload:{id:operation.id,version,reason,payload}} : {type:'operation.delete',payload:{id:operation.id,version,reason}});
        notify(mode === 'edit' ? 'Opération corrigée. Les soldes liés ont été recalculés.' : 'Opération supprimée des calculs. Son historique est conservé.'); close();
      } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
    }}><div className="modal-body">
      <p className="correction-policy">Heure limite : {dateLabel(new Date(operationDeadline(operation)).toISOString(),{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})}. Ce délai reste celui de l’enregistrement initial.</p>
      {mode === 'edit' ? <PayloadFields payload={payload} type={operation.command.type} update={setPayload} /> : <p>Cette opération sera retirée des calculs. Les effets sur le stock, l’argent et les dettes seront annulés. Si une opération liée ne peut plus être validée, la suppression sera refusée avec son motif.</p>}
      <Field label="Motif de la correction" hint="De 5 à 500 caractères ; conservé dans l’historique."><Input value={reason} onChange={event => setReason(event.target.value)} required minLength={5} maxLength={500} /></Field>
      <ErrorMessage error={error} />
    </div><FormFooter busy={busy || synchronizing} blocked={now >= operationDeadline(operation) && deadlineProblem(operation)} onClose={close} label={mode === 'edit' ? 'Enregistrer la modification' : 'Confirmer la suppression'} /></form>
  </Modal>;
}

function PayloadFields({ payload, type, update, prefix = '' }: { payload: Payload; type: BusinessCommand['type']; update: (value: Payload) => void; prefix?: string }) {
  const {data,profiles,profile} = useStore();
  const keys = Object.keys(payload).filter(key => key !== 'expected' && (key in labels || key in arrays || key === 'kind'));
  const change = (key: string,value: unknown) => {
    const next = {...payload,[key]:value};
    if (type === 'day.employee' && key === 'status' && value !== 'worked') Object.assign(next,{cash:0,momo:0,shortage:0,clientCredits:[]});
    if (type === 'punishment.propose' && key === 'kind') {
      if (value !== 'fine') next.amount=0;
      if (value === 'suspension') { next.startsOn ||= payload.date;next.endsOn ||= payload.date; }
    }
    update(next);
  };
  return <div className="correction-fields">{keys.map(key => {
    const value = payload[key]; const label = `${prefix}${key === 'actual' && type === 'manager.inventory' ? 'Valeur réellement comptée (FCFA)' : labels[key] || 'Nature'}`;
    if (key in arrays && Array.isArray(value)) {
      const schema = arrays[key];
      const add = () => {
        let row: Payload;
        if (key === 'clientCredits') row = {client:'',contact:'',amount:0};
        else if (key === 'productTotals') row = {productId:data.products[0]?.id || '',sold:0,casesSold:0};
        else if (key === 'lines') row = {productId:data.products[0]?.id || '',...(type === 'inventory.record' ? {actual:0} : type === 'sheet.create' ? {received:1,sold:1,casesSold:0} : {quantity:1})};
        else return;
        change(key,[...value,row]);
      };
      return <section className="correction-array" key={key}><h3>{schema.label}</h3>{value.map((row: Payload,index) => <div className="correction-row" key={index}><PayloadFields payload={Object.fromEntries(schema.fields.filter(field => field in row).map(field => [field,row[field]]))} type={type} prefix={`${prefix}${index+1} · `} update={next => change(key,value.map((item,i) => i === index ? {...item,...next} : item))} />{['clientCredits','lines','productTotals'].includes(key) && <Button type="button" variant="ghost" onClick={() => change(key,value.filter((_,i) => i !== index))}>Retirer la ligne {index+1}</Button>}</div>)}{['clientCredits','lines','productTotals'].includes(key) && <Button type="button" variant="secondary" onClick={add}>Ajouter une ligne · {schema.label}</Button>}</section>;
    }
    let options: {value:string;label:string}[] | undefined;
    const changeValue = (next: unknown) => change(key, key === 'paid' ? next === 'true' : next);
    if (key === 'employeeId') options = data.employees.map(row => ({value:row.id,label:row.name}));
    if (key === 'productId') options = data.products.map(row => ({value:row.id,label:row.name}));
    if (key === 'managerId') options = [...new Map([...(profile?[profile]:[]),...profiles].map(row => [row.id,row])).values()].filter(row => row.role !== 'pending').map(row => ({value:row.id,label:row.name}));
    if (key === 'status') options = [{value:'worked',label:'A travaillé'},{value:'rest',label:'Repos'},{value:'absent',label:'N’a pas travaillé'}];
    if (key === 'method') options = [{value:'cash',label:'Cash'},{value:'momo',label:'Mobile Money'}];
    if (key === 'source') options = [{value:'reserve',label:'Réserve'},{value:'counter',label:'Comptoir'}];
    if (key === 'reason' && type === 'stock.loss') options = [{value:'casse',label:'Casse'},{value:'fuite',label:'Fuite'}];
    if (key === 'paid') options = [{value:'true',label:'Déjà payée'},{value:'false',label:'À payer au retrait'}];
    if (key === 'kind') options = (type === 'punishment.propose' ? [['warning','Avertissement'],['fine','Amende'],['suspension','Mise à pied']] : type === 'inventory.record' ? [['initial','Inventaire de départ'],['periodic','Inventaire périodique']] : [['advance','Avance'],['other','Autre retenue'],['shortage','Manquant'],['credit','Dette client']]).map(([value,label]) => ({value,label}));
    return <Field label={label} key={key}>{options ? <Select value={String(value ?? '')} onChange={event => changeValue(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</Select> : numeric.has(key) ? <Input type="number" min={0} max={1_000_000_000_000} step={1} inputMode="numeric" value={Number(value || 0)} onChange={event => {
      const next = {...payload,[key]:Number(event.target.value)};
      if (type === 'manager.allocate' && key === 'sobebra') next.other = Number(payload.sobebra || 0)+Number(payload.other || 0)-Number(event.target.value);
      update(next);
    }} required /> : <Input type={key === 'month' ? 'month' : ['date','startsOn','endsOn'].includes(key) ? 'date' : 'text'} value={String(value ?? '')} onChange={event => change(key,event.target.value)} />}</Field>;
  })}</div>;
}
