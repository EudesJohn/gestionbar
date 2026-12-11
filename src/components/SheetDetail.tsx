import { useState } from 'react';
import { useStore } from '../store';
import { receivedValue, remainingValue, salesValue } from '../lib/domain';
import { dateLabel, fcfa } from '../lib/format';
import { Avatar, Badge, Button, Empty, ErrorMessage, Field, Input, Modal } from './ui';
import { lineAmount } from '../lib/business';
import { requestResolution } from './ActionFeedback';

export function SheetDetail({ id, close, notify }: { id: string; close: () => void; notify: (text: string) => void }) {
  const { data, profile, profiles, execute, pending } = useStore();
  const sheet = data.sheets.find(s => s.id === id)!;
  const employee = data.employees.find(e => e.id === sheet?.employeeId);
  const [reverse, setReverse] = useState(false); const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  if (!sheet || !employee) return <Modal title="Saisie supprimée" onClose={close}><Empty title="Cette saisie a été supprimée des calculs" text="Son original et le motif de la suppression restent disponibles dans Corrections · 5 h." /></Modal>;
  const amount = sheet.mode === 'amount';
  const pointSheets = sheet.collectionSheetId ? data.sheets.filter(s => s.status === 'validated' && s.collectionSheetId === sheet.collectionSheetId) : [sheet];
  const pointSheet = data.sheets.find(s => s.id === sheet.collectionSheetId) || sheet;
  const managerName = profiles.find(p => p.id === sheet.managerId)?.name || (profile && profile.id === sheet.managerId ? profile.name : 'Gérant rattaché à cette fiche');
  const closed = data.closures.some(c => c.date === sheet.date);
  const local = pending.some(item => (item.command.type === 'sheet.create' || item.command.type === 'sheet.issue') && item.command.payload.id === id);
  const canCorrect = sheet.status === 'validated' && !closed && !sheet.collectionSheetId && (profile?.role === 'admin' || (profile?.role === 'manager' && (!amount || sheet.managerId === profile.id)));
  return <Modal title={`Fiche de ${employee.name}`} description={dateLabel(sheet.date)} onClose={() => !busy && close()} wide>
    <div className="modal-body">
      <div className="detail-top"><Avatar name={employee.name} color={employee.color} /><span><strong>{employee.name}</strong><small>{sheet.note || 'Fiche journalière individuelle'}</small></span><Badge tone={local ? 'orange' : sheet.status === 'validated' ? 'green' : 'gray'}>{local ? 'En attente de synchronisation' : sheet.status === 'validated' ? 'Validée' : 'Annulée'}</Badge></div>
      {amount ? <>
        <div className="detail-callout"><span>{sheet.entrySource === 'daily_receipt' ? 'Total déclaré de la serveuse' : 'Marchandise prise / vente totale déclarée'}</span><strong>{fcfa(sheet.merchandiseValue || 0)}</strong><p>Compte du gérant : {managerName}</p></div>
        <p className="form-note">{sheet.entrySource === 'daily_receipt' ? 'Cash, Momo et manquant ont été saisis directement en fin de service. Les dettes clients sont suivies sans retenue sur le salaire de la serveuse.' : sheet.collectionStatus==='pending'?'Les prises de la journée seront additionnées et les montants rapportés saisis dans le point de la journée.':'Le cash, le Mobile Money, les dépenses, les crédits et le manquant correspondent au point enregistré en fin de journée.'}</p>
      </> : <>
        <Badge tone="gray">{sheet.lines.some(l=>l.amount!=null)?'Fiche détaillée par produit':'Ancienne fiche détaillée par produit'}</Badge>
        <div className="table-scroll"><table><thead><tr><th>Produit</th><th className="numeric">Reçu</th><th className="numeric">Vendu</th><th className="numeric">Reste</th><th className="numeric">Ventes</th></tr></thead><tbody>{sheet.lines.map(l => <tr key={l.productId}><td>{data.products.find(p => p.id === l.productId)?.name}</td><td className="numeric">{l.received}</td><td className="numeric">{l.sold}</td><td className="numeric">{l.received - l.sold}</td><td className="numeric">{fcfa(lineAmount(l))}</td></tr>)}</tbody></table></div>
        <div className="mini-totals"><span>Marchandise reçue<strong>{fcfa(receivedValue(sheet))}</strong></span><span>Ventes déclarées<strong>{fcfa(salesValue(sheet))}</strong></span><span>Reste déclaré<strong>{fcfa(remainingValue(sheet))}</strong></span></div>
      </>}
      {pointSheets.length>1&&<div className="detail-callout"><span>Point commun à {pointSheets.length} prises de cette serveuse</span><strong>{fcfa(pointSheets.reduce((n,s)=>n+receivedValue(s),0))}</strong><p>Les montants ci-dessous couvrent toutes ces prises et sont comptés une seule fois dans les rapports.</p></div>}
      <div className="mini-totals"><span>Cash remis<strong>{fcfa(pointSheet.cash)}</strong></span><span>Momo remis<strong>{fcfa(pointSheet.momo)}</strong></span><span>Total effectivement remis<strong>{fcfa(pointSheet.cash + pointSheet.momo)}</strong></span></div>
      <div className="payroll-breakdown"><span>Dépenses : {pointSheet.expenseNote || 'Aucune'}<strong>{fcfa(pointSheet.expense)}</strong></span><span>Crédits clients à la validation<strong>{fcfa(pointSheet.credit)}</strong></span><span>Manquant imputé à la serveuse<strong className="orange-text">{fcfa(pointSheet.shortage)}</strong></span>{!amount && <span>Dépôt historique (inclus dans les encaissements)<strong>{fcfa(sheet.deposit)}</strong></span>}</div>
      {!!pointSheet.clientCredits?.length && <div className="table-scroll"><table><thead><tr><th>Client</th><th>Contact</th><th className="numeric">Montant initial dû</th></tr></thead><tbody>{pointSheet.clientCredits.map((client, i) => <tr key={i}><td>{client.client}</td><td>{client.contact || 'Non renseigné'}</td><td className="numeric">{fcfa(client.amount)}</td></tr>)}</tbody></table></div>}
      {!amount && sheet.client && <p>Client : {sheet.client}</p>}
      <p className="form-note">Les montants ci-dessus sont ceux de la validation. Consultez « Dettes & manquants » pour les soldes après remboursements. {amount && 'Les dépôts au promoteur sont suivis dans « Compte du gérant ».'}</p>
      {closed && <p className="form-note">Journée clôturée : cette fiche est verrouillée.</p>}
      {sheet.reversalReason && <p className="form-note">Motif d’annulation : {sheet.reversalReason}</p>}
      {reverse && <form onSubmit={async event => { event.preventDefault(); setBusy(true); setError(''); try { const result = await execute({ type: 'sheet.reverse', payload: { id, reason } }); notify(result === 'queued' ? 'Correction en attente de confirmation.' : 'Fiche annulée par une écriture inverse. Vous pouvez saisir la fiche corrigée.'); close(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}>
        <Field label="Motif détaillé de la correction"><Input value={reason} onChange={e => setReason(e.target.value)} minLength={5} required /></Field>
        <p className="form-note">{amount ? 'La marchandise revient en valeur au compte du gérant et les remises cash/Momo sont inversées.' : 'Les quantités sont réintégrées à la réserve.'} Les dettes non remboursées sont soldées par une écriture inverse. Une fiche avec règlement ou des fonds déjà déposés peut nécessiter une régularisation.</p>
        <ErrorMessage error={error} /><Button type="submit" variant="danger" disabled={busy}>Confirmer l’annulation</Button>
      </form>}
    </div><div className="form-footer"><Button type="button" variant="secondary" onClick={() => requestResolution({page:'corrections'})}>Modifier ou supprimer · 5 h</Button>{canCorrect && !reverse && <Button type="button" variant="danger" onClick={() => setReverse(true)}>Corriger cette fiche</Button>}<Button type="button" variant="secondary" disabled={busy} onClick={close}>Fermer</Button></div>
  </Modal>;
}
