import { ActionButton } from './Help';
import { useEffect, useState } from 'react';
import { Banknote, ClipboardCheck, Package, Plus, Undo2, Wallet } from 'lucide-react';
import { useStore } from '../store';
import { managerBalance, managerFamilyBalance } from '../lib/domain';
import { dateLabel, fcfa, money, today, uid } from '../lib/format';
import type { Command, CustodyLine } from '../types';
import { Badge, Button, Empty, ErrorMessage, Field, FormFooter, Input, Modal, PageTitle, SectionTitle, Select, Stat } from './ui';
import { custodyValue,priceLabel,quantityLabel } from '../lib/business';
import { stockBreakdownText } from '../lib/stock-display';
import { theoreticalValues, inventoryGap } from '../lib/inventory-cycle';
import { consignmentPool } from '../lib/consignments';
import { QuantityInput } from './BottleStockPages';
import { CreateAccount } from './AccountsPanel';
import { ManagerStockSummary } from './ManagerStockSummary';
import type { ManagerSelection } from './ManagerStockSummary';
import { demoProblem, noManagerProblem, productLineProblem, synchronizationProblems } from '../lib/action-feedback';
import type { ActionProblem } from '../lib/action-feedback';

const amountInput = { type: 'number', min: 0, max: 1000000000, step: 1, inputMode: 'numeric' } as const;
const labels = { loss: 'Casse / fuite au comptoir', entrust: 'Marchandise confiée', sales: 'Produits pris / fiche serveuse', collection: 'Point de la journée', deposit: 'Dépôt au promoteur', repayment: 'Dette remboursée', reversal: 'Écriture inverse', family_allocation: 'Répartition par famille', inventory_adjustment: 'Inventaire du comptoir validé', consignment: 'Boissons consignées' };

function custodyDetail(line: CustodyLine) {
  if (line.stockUnit === 'case') return `${line.quantity} casier(s) × ${fcfa(line.price)}`;
  if ((line.priceQuantity ?? 1) > 1) return `${line.quantity} bouteilles / unités · ${priceLabel(line)}${line.casePrice ? ` · casier : ${fcfa(line.casePrice)}` : ''} = ${fcfa(line.amount ?? 0)}`;
  if (line.amount === undefined) return `${line.quantity} bouteilles / unités · prix unitaire de référence ${fcfa(line.price)}`;
  if (line.casePrice && line.pack) {
    const cases = Math.floor(line.quantity / line.pack), loose = line.quantity % line.pack;
    return `${[cases && `${cases} casier(s) de ${line.pack} × ${fcfa(line.casePrice)}`, loose && `${loose} bouteille(s) × ${fcfa(line.price)}`].filter(Boolean).join(' + ')} = ${fcfa(line.amount)}`;
  }
  return `${line.quantity} unités × ${fcfa(line.price)} = ${fcfa(line.amount)}`;
}

export function ManagerAccount({ notify, managerId, managers, setManagerId, quantityView, setQuantityView, date, initialOperation }: ManagerSelection & { notify: (message: string) => void; date?: string; initialOperation?: 'entrust' | 'allocate' }) {
  const { data, profile, demo, online, needsAuthentication } = useStore();
  const [creating, setCreating] = useState(false);
  const [modal, setModal] = useState<'entrust' | 'deposit' | 'inventory' | 'allocate' | null>(null);
  useEffect(() => {
    const stock = managerFamilyBalance(data, managerId);
    if (profile?.role === 'admin' && managerId && initialOperation && (initialOperation !== 'allocate' || stock.unallocated > 0 && stock.pendingCount === 0)) setModal(initialOperation);
  }, [initialOperation, managerId, profile?.role]);
  const [reverse, setReverse] = useState('');
  const balance = managerBalance(data, managerId);
  const familyBalance = managerFamilyBalance(data, managerId);
  const entries = (data.managerLedger || []).filter(e => e.managerId === managerId);
  const inventories = (data.managerInventories || []).filter(i => i.managerId === managerId);
  const pendingDate = data.sheets.filter(sheet => sheet.managerId === managerId && sheet.status === 'validated' && sheet.collectionStatus === 'pending').map(sheet => sheet.date).sort()[0];
  const allocationProblems: ActionProblem[] = !managerId ? [noManagerProblem] : [
    ...(familyBalance.unallocated <= 0 ? [{ title: familyBalance.unallocated === 0 ? 'Stock déjà réparti' : 'Écart de répartition', reason: familyBalance.unallocated === 0 ? 'Ce compte ne possède plus de solde non classé à répartir.' : `La répartition présente un écart de ${fcfa(familyBalance.unallocated)}.`, steps: [familyBalance.unallocated === 0 ? 'Consultez les soldes Sobebra et Autres produits. Vous pouvez reprendre votre point si les stocks sont suffisants.' : 'Vérifiez les écritures de l’historique du compte avec l’administrateur avant une régularisation.'] }] : []),
    ...(familyBalance.pendingCount > 0 ? [{ title: 'Prises à terminer', reason: `${familyBalance.pendingCount} prise(s), pour ${fcfa(familyBalance.pending)}, attendent encore leur point.`, steps: ['Terminez ces prises avant de répartir le solde non classé.'], action: { label: 'Terminer les prises en attente', target: { modal: 'closure' as const, date: pendingDate, managerId } } }] : []),
  ];
  return <>
    <PageTitle eyebrow="LE COMPTOIR, EN VALEUR" title="Compte du gérant" description={`${managers.find(manager=>manager.id===managerId)?.name||profile?.name||'Gérant'} — stock restant Sobebra et Autres produits, argent détenu et dépôts au promoteur.`}
      actions={<>{profile?.role === 'admin' && <><Button icon={Package} blocked={!managerId && noManagerProblem} onClick={() => setModal('entrust')}>Confier des casiers</Button>{data.dailyControlVersion===1&&<Button variant="secondary" blocked={allocationProblems} onClick={() => setModal('allocate')}>Répartir le solde non classé</Button>}</>}<Button variant="secondary" icon={Banknote} blocked={!managerId && noManagerProblem} onClick={() => setModal('deposit')}>Enregistrer un dépôt</Button><Button variant="secondary" icon={ClipboardCheck} blocked={!managerId && noManagerProblem} onClick={() => setModal('inventory')}>Inventaire en valeur</Button></>} />
    {!managerId && <Empty title="Créez d’abord le compte du gérant" text={demo ? 'La création de vrais comptes est disponible sur le site en ligne.' : 'Créez un accès personnel pour votre gérant. Vous pourrez ensuite lui confier la marchandise.'}>
      {profile?.role === 'admin' && <Button icon={Plus} blocked={demo ? demoProblem : synchronizationProblems(online, needsAuthentication)} onClick={() => setCreating(true)}>Créer un gérant</Button>}
    </Empty>}
    {managerId && <ManagerStockSummary date={date} managerId={managerId} managers={managers} setManagerId={setManagerId} quantityView={quantityView} setQuantityView={setQuantityView} />}
    <div className="stats-grid three">
      <Stat label="Cash détenu par le gérant" value={money(balance.cash)} icon={Banknote} color="blue" />
      <Stat label="Momo détenu par le gérant" value={money(balance.momo)} icon={Wallet} color="purple" />
      <Stat label="Valeur totale à justifier" value={money(balance.total)} icon={ClipboardCheck} color="orange" note="Stock restant + cash détenu + Momo détenu" />
    </div>
    <div className="info-box"><ClipboardCheck size={20} /><p>{data.reserveVersion===1?'Une remise diminue la réserve disponible et augmente la marchandise confiée à ce gérant. Le total physique du bar reste identique jusqu’à la vente ou au comptage.':data.featureVersion===4?'La remise au gérant transfère la responsabilité de la marchandise en valeur. Le stock physique du bar ne diminue que lors des ventes détaillées ou du comptage.':'Une remise de 10 casiers au prix de vente de 6 000 FCFA ajoute 60 000 FCFA.'} Un point individuel ajoute le cash et le Momo réellement reçus. Les manquants sont à la charge de la serveuse ; les crédits restent à la charge des clients. Un dépôt retire les fonds déjà encaissés.</p></div>
    <section className="panel secondary-section"><SectionTitle title="Historique du compte" description="Chaque opération reste enregistrée. Une correction passe par une écriture inverse." />
      <div className="table-scroll secondary-section"><table><thead><tr><th>Date</th><th>Opération / référence</th><th className="numeric">Marchandise</th><th className="numeric">Cash</th><th className="numeric">Momo</th><th className="numeric">Manquants / dettes clients</th><th /></tr></thead><tbody>
        {[...entries].reverse().map(entry => <tr key={entry.id}><td>{dateLabel(entry.date, { day: 'numeric', month: 'short' })}</td><td><strong>{labels[entry.kind]}</strong><small className="cell-note">{entry.note}</small>{entry.lines?.map(line => <small className="cell-note" key={line.productId}>{data.products.find(p => p.id === line.productId)?.name} : {custodyDetail(line)}</small>)}{!!entry.lines?.length&&<small className="cell-note">Total de la remise : {fcfa(Math.abs(entry.merchandiseDelta))}.{entry.lines.some(line=>line.stockUnit==='bottle'&&line.amount===undefined)&&' Le détail des tarifs casier de cette ancienne remise n’a pas été conservé.'}</small>}</td>
          <td className="numeric">{entry.merchandiseDelta > 0 ? '+' : ''}{money(entry.merchandiseDelta)}</td><td className="numeric">{entry.cashDelta > 0 ? '+' : ''}{money(entry.cashDelta)}</td><td className="numeric">{entry.momoDelta > 0 ? '+' : ''}{money(entry.momoDelta)}</td><td className="numeric orange-text">{entry.employeeDebt ? fcfa(entry.employeeDebt) : '—'}</td>
          <td>{profile?.role === 'admin' && ['entrust', 'deposit'].includes(entry.kind) && !entries.some(e => e.reversalOf === entry.id) && <ActionButton className="icon-button" aria-label={`Annuler ${labels[entry.kind]} du ${entry.date}`} onClick={() => setReverse(entry.id)}><Undo2 size={17} /></ActionButton>}</td></tr>)}
      </tbody></table></div>{!entries.length && <Empty title="Aucune marchandise confiée" text="Les remises en casiers, les fiches des serveuses, les dépôts et les remboursements apparaîtront ici." />}
    </section>
    <section className="panel secondary-section"><SectionTitle title="Inventaires du comptoir en valeur" description="Comparaison au prix de vente. Un écart est signalé pour vérification ; il ne modifie pas silencieusement le compte ni le salaire d’une serveuse." />
      <div className="table-scroll secondary-section"><table><thead><tr><th>Date</th><th className="numeric">Valeur attendue</th><th className="numeric">Valeur comptée</th><th className="numeric">Écart</th><th>Observation</th></tr></thead><tbody>{[...inventories].reverse().map(i => <tr key={i.id}><td>{dateLabel(i.date)}</td><td className="numeric">{fcfa(i.expected)}</td><td className="numeric">{fcfa(i.actual)}</td><td className="numeric"><Badge tone={i.gap ? 'orange' : 'green'}>{i.gap > 0 ? '+' : ''}{fcfa(i.gap)}</Badge></td><td>{i.note}</td></tr>)}</tbody></table></div>{!inventories.length && <p className="panel-note">Aucun inventaire en valeur enregistré pour ce compte.</p>}
    </section>
    {modal === 'allocate' && <AllocateFamily managerId={managerId} close={() => setModal(null)} notify={notify} />}
    {modal && modal !== 'allocate' && <ManagerOperation type={modal} managerId={managerId} close={() => setModal(null)} notify={notify} />}
    {reverse && <ReverseEntry id={reverse} close={() => setReverse('')} notify={notify} />}
    {creating && profile?.role === 'admin' && <CreateAccount managerOnly onCreated={setManagerId} close={() => setCreating(false)} notify={notify} />}
  </>;
}

function AllocateFamily({ managerId, close, notify }: { managerId: string; close: () => void; notify: (message: string) => void }) {
  const { data, execute, busy: synchronizing } = useStore();
  const balance = managerFamilyBalance(data, managerId);
  const [sobebraShare, setSobebraShare] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const otherShare = balance.unallocated - sobebraShare;
  const allocationBlockers: ActionProblem[] = [
    ...(balance.pendingCount ? [{ title: 'Prises en attente', reason: `${balance.pendingCount} prise(s) doivent être terminées avant la répartition.`, steps: ['Fermez cette saisie et terminez le point des prises en attente.'] }] : []),
    ...(!Number.isSafeInteger(sobebraShare) || sobebraShare < 0 || sobebraShare > balance.unallocated ? [{ title: 'Répartition incohérente', reason: `La part Sobebra doit être comprise entre 0 et ${fcfa(balance.unallocated)}.`, steps: ['Corrigez la part attribuée à Sobebra. Le reste sera attribué automatiquement aux autres produits.'] }] : []),
  ];
  return <Modal title="Répartir le solde non classé" description="Classez uniquement la marchandise encore non attribuée dans le grand livre du gérant." onClose={() => !busy && close()}>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try {
      const command: Command = { type: 'manager.allocate', payload: { id: uid(), managerId, date: today(), expected: balance.merchandise, sobebra: sobebraShare, other: otherShare, note } };
        const result = await execute(command);
        notify(result === 'queued' ? 'Répartition conservée en attente de synchronisation.' : 'Solde du gérant réparti par famille.'); close();
      } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
    }}>
      <div className="modal-body">
        <div className="mini-totals"><span>Solde non classé<strong>{fcfa(balance.unallocated)}</strong></span><span>Sobebra actuellement<strong>{fcfa(balance.sobebra)}</strong></span><span>Autres produits actuellement<strong>{fcfa(balance.other)}</strong></span></div>
        {balance.pending > 0 && <div className="info-box"><ClipboardCheck size={19} /><p>Terminez les prises en attente ({fcfa(balance.pending)}) avant de répartir ce solde.</p></div>}
        <Field label="Part du solde non classé à attribuer à Sobebra (FCFA)" hint={`Le reste, ${fcfa(otherShare)}, sera attribué aux autres produits.`}><Input {...amountInput} max={balance.unallocated} value={sobebraShare} onChange={event => setSobebraShare(Number(event.target.value))} required /></Field>
        <div className="calculation-result"><span>Après répartition<small>Sobebra · Autres produits</small></span><strong>{fcfa(balance.sobebra + sobebraShare)} · {fcfa(balance.other + otherShare)}</strong></div>
        <Field label="Motif de la répartition"><Input value={note} onChange={event => setNote(event.target.value)} minLength={5} maxLength={500} required placeholder="Ex. répartition du solde initial selon inventaire" /></Field>
        <ErrorMessage error={error} />
      </div>
      <FormFooter busy={busy || synchronizing} blocked={allocationBlockers} onClose={close} label="Enregistrer la répartition" />
    </form>
  </Modal>;
}

function ManagerOperation({ type, managerId, close, notify }: { type: 'entrust' | 'deposit' | 'inventory'; managerId: string; close: () => void; notify: (message: string) => void }) {
  const { data, execute, profile } = useStore();
  const [lines, setLines] = useState<{ productId: string; quantity: number }[]>([]);
  const [value, setValue] = useState(0); const [method, setMethod] = useState<'cash' | 'momo'>('cash'); const [note, setNote] = useState('');
  const [actualSobebra, setActualSobebra] = useState(0); const [actualOther, setActualOther] = useState(0); const [employeeId, setEmployeeId] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const balance = managerBalance(data, managerId);
  const availableProducts = data.products.filter(product=>data.reserveVersion===1?(product.reserveStock??0)>0:product.stock>0);
  const addProductProblem = data.reserveVersion===1&&!availableProducts.length&&data.products.some(product=>product.reserveStock==null)
    ? {title:'Réserve à compter',reason:'La quantité disponible en réserve n’est pas encore connue.',steps:['Dans Stock & inventaire, utilisez « Compter la réserve » pour les produits concernés.'],action:{label:'Compter la réserve',target:{page:'stock' as const}}}
    : productLineProblem({...data,products:data.products.map(product=>({...product,stock:data.reserveVersion===1?product.reserveStock??0:product.stock}))}, lines.map(line => line.productId));
  const pendingPointDate = data.sheets.filter(sheet => sheet.managerId === managerId && sheet.date <= today() && sheet.status === 'validated' && sheet.entrySource === 'daily_receipt' && !data.dailyManagerPoints?.some(point => point.managerId === managerId && point.date === sheet.date)).map(sheet => sheet.date).sort()[0];
  const operationBlockers: ActionProblem[] = type === 'deposit' ? [
    ...(pendingPointDate ? [{ title: 'Point à valider avant le dépôt', reason: `Le point du ${dateLabel(pendingPointDate)} attend encore sa répartition par famille.`, steps: ['Validez le point de cette journée avant de remettre les fonds au promoteur.'], action: { label: 'Terminer le point de la journée', target: { modal: 'closure' as const, date: pendingPointDate, managerId } } }] : []),
    ...(value > balance[method] ? [{ title: 'Fonds insuffisants', reason: `Le solde ${method === 'cash' ? 'Cash' : 'Momo'} est de ${fcfa(balance[method])}, pour un dépôt de ${fcfa(value)}.`, steps: ['Vérifiez le mode du dépôt et saisissez uniquement le montant réellement disponible et remis.'] }] : []),
  ] : type === 'entrust' ? [
    ...(!lines.length?[{ title: 'Aucun produit à confier', reason: 'La remise ne contient encore aucun produit.', steps: ['Utilisez « Ajouter un produit à confier », puis indiquez les quantités réellement remises.'] }]:[]),
    ...lines.flatMap(line=>{const product=data.products.find(p=>p.id===line.productId);return data.reserveVersion===1&&product&&(product.reserveStock==null||line.quantity>(product.reserveStock??0))?[{title:'Réserve insuffisante',reason:`${product.name} : ${product.reserveStock==null?'réserve à compter':quantityLabel(product,product.reserveStock)}.`,steps:['Vérifiez la réserve dans Stock & inventaire et corrigez la quantité à confier.'],action:{label:'Ouvrir le stock',target:{page:'stock' as const}}}]:[];}),
  ] : [];
  const total = lines.reduce((sum, line) => { const p = data.products.find(p => p.id === line.productId); return sum + (p?(data.featureVersion===4?custodyValue(p,line.quantity):line.quantity*p.price*(p.stockUnit === 'case' ? 1 : p.pack)):0); }, 0);
  return <Modal title={type === 'entrust' ? 'Confier des casiers au gérant' : type === 'deposit' ? 'Dépôt au promoteur' : 'Inventaire du comptoir en valeur'} description={type === 'entrust' ? data.reserveVersion===1?'La remise sort de la réserve et rejoint le compte du gérant au prix de vente. Elle ne constitue pas une vente.':data.featureVersion === 4 ? 'Responsabilité calculée au prix de vente. Les quantités restent dans le stock physique du bar jusqu’à leur vente ou au prochain comptage.' : 'Valeur calculée au prix de vente. La marchandise sort du stock central une seule fois.' : type === 'deposit' ? 'Argent déjà encaissé, effectivement remis ou transféré au promoteur.' : 'Saisissez la valeur de vente de la marchandise réellement restante.'} onClose={() => !busy && close()} wide={type === 'entrust'}>
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); setError(''); try {
      const shared = { id: uid(), managerId, date: today(), note };
      const command: Command = type === 'entrust' ? { type: 'manager.entrust', payload: { ...shared, lines } } : type === 'deposit' ? { type: 'manager.deposit', payload: { ...shared, amount: value, method } } : { type: 'manager.inventory', payload: profile?.role === 'admin' && data.inventoryCycleVersion === 1 ? { ...shared, actual: actualSobebra + actualOther, chargeShortage: true, actualSobebra, actualOther, employeeId: employeeId || undefined } : { ...shared, actual: value } };
      const result = await execute(command); notify(result === 'queued' ? 'Opération conservée en attente de confirmation.' : 'Compte du gérant mis à jour.'); close();
    } catch (error) { setError((error as Error).message); } finally { setBusy(false); } }}>
      <div className="modal-body">
        {type === 'entrust' ? <>
          {lines.map((line, i) => <div className="form-grid" key={i}>
            <Field label={`Produit ${i + 1}`}><Select value={line.productId} required onChange={e => setLines(rows => rows.map((r, n) => n === i ? { ...r, productId: e.target.value } : r))}>{data.products.filter(p => p.id === line.productId || !lines.some(l => l.productId === p.id)).map(p => <option value={p.id} key={p.id}>{p.name} · {data.featureVersion===4?stockBreakdownText(p, data.reserveVersion):`${fcfa(p.price * (p.stockUnit === 'case' ? 1 : p.pack))} / casier`}</option>)}</Select></Field>
            {data.featureVersion===4?<QuantityInput product={data.products.find(p=>p.id===line.productId)!} value={line.quantity} label={`Remise ${i+1}`} onChange={quantity=>setLines(rows=>rows.map((r,n)=>n===i?{...r,quantity}:r))}/>:<Field label={`Nombre de casiers ${i + 1}`}><Input {...amountInput} min={1} max={100000} value={line.quantity} onChange={e => setLines(rows => rows.map((r, n) => n === i ? { ...r, quantity: Number(e.target.value) } : r))} required /></Field>}
            {data.reserveVersion===1&&data.products.find(p=>p.id===line.productId)&&<small>{stockBreakdownText(data.products.find(p=>p.id===line.productId)!, data.reserveVersion)}</small>}
          </div>)}
          <Button type="button" variant="secondary" icon={Plus} blocked={addProductProblem} onClick={() => { const p = availableProducts.find(p => !lines.some(l => l.productId === p.id)); if (p) setLines(rows => [...rows, { productId: p.id, quantity: 1 }]); }}>Ajouter un produit à confier</Button>
          {!!lines.length && <Button type="button" variant="ghost" onClick={() => setLines(rows => rows.slice(0, -1))}>Retirer la dernière ligne</Button>}
          <div className="calculation-result"><span>Valeur ajoutée au compte du gérant</span><strong>{fcfa(total)}</strong></div>
        </> : <>
          <div className="mini-totals"><span>{type === 'inventory' ? 'Théorique du comptoir' : 'Cash disponible'}<strong>{fcfa(type === 'inventory' ? balance.merchandise : balance.cash)}</strong></span>{type === 'deposit' && <span>Momo disponible<strong>{fcfa(balance.momo)}</strong></span>}</div>
          {type === 'inventory' && (() => { const fam = managerFamilyBalance(data, managerId); const values = theoreticalValues(data);
            const gap = inventoryGap({ sobebra: fam.sobebra, other: fam.other, total: fam.merchandise }, actualSobebra, actualOther);
            return <><div className="mini-totals">
              <span>Théorique comptoir Sobebra<strong>{fcfa(fam.sobebra)}</strong></span>
              <span>Théorique comptoir autres produits<strong>{fcfa(fam.other)}</strong></span>
              <span>Théorique total du bar (réserve + comptoir)<strong>{fcfa(values.total.total)} · Sobebra {fcfa(values.total.sobebra)} · autres {fcfa(values.total.other)}</strong></span>
              <span>Théorique réserve du promoteur (jamais imputée au gérant)<strong>{values.reserve ? `${fcfa(values.reserve.total)} · Sobebra ${fcfa(values.reserve.sobebra)} · autres ${fcfa(values.reserve.other)}` : 'Répartition à compter'}</strong></span>
            </div>
            <p className="form-note">Le théorique du comptoir est déjà net des ventes des points validés (cash, Momo, manquants quotidiens et dettes serveuses déjà enregistrés) et des casses/fuites déclarées : seul un manquant nouveau, inexpliqué, sera imputé. Comptez les bouteilles pleines du comptoir (frigo et comptoir), en valeur de vente par famille.</p>
            {(()=>{const pool=consignmentPool(data,managerId);return pool.quantity>0&&<p className="info-box">Boissons consignées présentes sur ce comptoir : déjà payées {fcfa(pool.paid.total)} (Sobebra {fcfa(pool.paid.sobebra)} · autres {fcfa(pool.paid.other)}) — elles appartiennent aux clients, ne les comptez pas dans le compté du gérant. À payer {fcfa(pool.unpaid.total)} (Sobebra {fcfa(pool.unpaid.sobebra)} · autres {fcfa(pool.unpaid.other)}) — comptez-les, elles sont encore sous la responsabilité du gérant. Ainsi, aucune consignation ne devient un manquant.</p>;})()}
            {profile?.role === 'admin' && data.inventoryCycleVersion === 1 ? <>
              <div className="form-grid">
                <Field label="Valeur Sobebra réellement comptée (FCFA)"><Input {...amountInput} value={actualSobebra} onChange={e => setActualSobebra(Number(e.target.value))} required /></Field>
                <Field label="Valeur autres produits réellement comptée (FCFA)"><Input {...amountInput} value={actualOther} onChange={e => setActualOther(Number(e.target.value))} required /></Field>
              </div>
              <Field label="Fiche de paie du gérant (si le gérant figure dans le personnel)"><Select value={employeeId} onChange={e => setEmployeeId(e.target.value)}><option value="">Aucune fiche rattachée : dette visible sur le compte du gérant</option>{data.employees.filter(e => e.status === 'active').map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</Select></Field>
              <div className="calculation-result"><span>{gap.shortage ? `Manquant nouveau imputé au gérant${employeeId ? ' et repris en retenue sur sa fiche de paie' : ''}` : gap.surplus ? 'Surplus signalé, sans crédit automatique' : 'Aucun écart'}</span><strong>{fcfa(gap.shortage || gap.surplus)}</strong></div>
              <p className="form-note">En validant, le compté devient le nouveau stock témoin du comptoir. Un surplus n’est pas crédité en argent ; la marchandise comptée reste sous la responsabilité du gérant.</p>
            </> : <p className="form-note">{profile?.role === 'admin' ? 'Actualisez l’application ou reconnectez-vous pour valider avec imputation du manquant nouveau.' : 'Votre comptage sera enregistré ; seul l’administrateur peut le valider et imputer un manquant nouveau.'}</p>}
            </>; })()}
          {type === 'deposit' && <Field label="Mode du dépôt"><Select value={method} onChange={e => setMethod(e.target.value as 'cash' | 'momo')}><option value="cash">Cash</option><option value="momo">Mobile Money</option></Select></Field>}
          {!(type === 'inventory' && profile?.role === 'admin' && data.inventoryCycleVersion === 1) && <Field label={type === 'inventory' ? 'Valeur de vente réellement comptée (FCFA)' : 'Montant effectivement déposé (FCFA)'}><Input {...amountInput} min={type === 'deposit' ? 1 : 0} value={value} onChange={e => setValue(Number(e.target.value))} required /></Field>}
          {type === 'inventory' && !(profile?.role === 'admin' && data.inventoryCycleVersion === 1) && <div className="calculation-result"><span>Écart de valeur</span><strong>{fcfa(value - balance.merchandise)}</strong></div>}
        </>}
        <Field label={type === 'deposit' ? 'Référence / destinataire du dépôt' : 'Référence / observation'}><Input value={note} onChange={e => setNote(e.target.value)} minLength={3} required placeholder="Une référence claire pour conserver la preuve" /></Field>
        <ErrorMessage error={error} />
      </div><FormFooter busy={busy} blocked={operationBlockers} onClose={close} label={type === 'inventory' ? (profile?.role === 'admin' && data.inventoryCycleVersion === 1 ? 'Valider l’inventaire du comptoir' : 'Enregistrer le comptage') : 'Valider l’opération'} />
    </form>
  </Modal>;
}
function ReverseEntry({ id, close, notify }: { id: string; close: () => void; notify: (message: string) => void }) {
  const { execute } = useStore(); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  return <Modal title="Corriger une opération du compte" description="L’original sera conservé. La correction ajoute une écriture inverse avec un motif." onClose={() => !busy && close()}>
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); setError(''); try { await execute({ type: 'manager.reverse', payload: { id, reason } }); notify('Écriture inverse enregistrée.'); close(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}><div className="modal-body"><Field label="Motif de correction"><Input value={reason} onChange={e => setReason(e.target.value)} required minLength={5} /></Field><ErrorMessage error={error} /></div><FormFooter busy={busy} onClose={close} label="Confirmer l’écriture inverse" /></form>
  </Modal>;
}
