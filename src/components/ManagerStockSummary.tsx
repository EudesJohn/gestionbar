import { ArrowRight, Package, Wine } from 'lucide-react';
import { useStore } from '../store';
import { managerFamilyBalance, receivedValue } from '../lib/domain';
import { fcfa, money, today } from '../lib/format';
import type { Profile } from '../types';
import { ActionButton, HelpScope } from './Help';
import { Field, SectionTitle, Select, Stat } from './ui';
import { ProductStockOverview } from './ProductStockOverview';
import type { QuantitySelection } from './ProductStockOverview';

export interface ManagerSelection extends QuantitySelection {
  managerId: string;
  managers: Profile[];
  setManagerId: (id: string) => void;
}

export function ManagerStockSummary({ managerId, managers, setManagerId, quantityView, setQuantityView, onAccount, date = today() }: ManagerSelection & { onAccount?: () => void; date?: string }) {
  const { data, profile } = useStore();
  const balance = managerFamilyBalance(data, managerId);
  const familiesAvailable = data.dailyControlVersion === 1;
  const pendingPoints = data.sheets.filter(sheet => sheet.managerId === managerId && sheet.status === 'validated' && sheet.entrySource === 'daily_receipt'
    && !data.dailyManagerPoints?.some(point => point.managerId === managerId && point.date === sheet.date));
  const pendingValue = pendingPoints.reduce((total, sheet) => total + receivedValue(sheet), 0);
  const familyNote = balance.unallocated ? 'Montant déjà classé · répartition à compléter' : 'Stock restant au prix de vente';
  return <HelpScope value="manager"><section className="manager-stock-summary" aria-label="Stock actuel du gérant">
    <ProductStockOverview date={date} quantityView={quantityView} setQuantityView={setQuantityView} />
    <SectionTitle title="Stock actuel du gérant" description={`${managers.find(manager => manager.id === managerId)?.name || profile?.name || 'Compte gérant'} · Valeur au prix de vente`}
      action={onAccount && <ActionButton className="text-button" onClick={onAccount}>Compte du gérant <ArrowRight size={14} /></ActionButton>} />
    {profile?.role === 'admin' && managers.length > 0 && <div className="manager-picker"><Field label="Compte à consulter"><Select value={managerId} onChange={event => setManagerId(event.target.value)}>{managers.map(manager => <option value={manager.id} key={manager.id}>{manager.name}{manager.id === profile.id ? ' · mon compte' : ''}</option>)}</Select></Field></div>}
    {managerId ? <>
      <div className="stats-grid three">
        <Stat label="Valeur du stock Sobebra" value={familiesAvailable ? money(balance.sobebra) : '—'} unit={familiesAvailable ? 'FCFA' : ''} icon={Wine} note={familiesAvailable ? familyNote : 'Classement par famille à activer'} />
        <Stat label="Valeur du stock Autres produits" value={familiesAvailable ? money(balance.other) : '—'} unit={familiesAvailable ? 'FCFA' : ''} icon={Package} color="blue" note={familiesAvailable ? familyNote : 'Classement par famille à activer'} />
        <Stat label="Valeur totale du stock restant" value={money(balance.merchandise)} icon={Package} note={familiesAvailable ? balance.unallocated ? 'Ancien stock non classé inclus' : 'Sobebra + Autres produits' : 'Total du compte gérant'} />
      </div>
      {!familiesAvailable ? <p className="stock-balance-notice">Le classement Sobebra / Autres produits doit être activé par l’administrateur. La valeur totale du stock reste disponible.</p>
        : balance.unallocated > 0 ? <p className="stock-balance-notice"><strong>{fcfa(balance.unallocated)} de stock restent à répartir.</strong> Les deux familles affichent uniquement les montants déjà classés. {profile?.role === 'admin' ? 'Utilisez « Répartir le solde non classé » dans le compte du gérant.' : 'Demandez à l’administrateur de répartir cet ancien stock.'}</p>
        : balance.unallocated < 0 && <p className="stock-balance-notice">La répartition de l’ancien stock présente un écart de {fcfa(balance.unallocated)} avec le total. L’administrateur doit vérifier l’historique du compte.</p>}
      {pendingPoints.length > 0 && <p className="stock-balance-notice">Points de journée à valider : {new Set(pendingPoints.map(sheet => sheet.date)).size}. {fcfa(pendingValue)} de produits seront déduits du stock après validation de leur répartition.</p>}
      {balance.pendingCount > 0 && <p className="stock-balance-notice">Anciennes prises en attente de point : {balance.pendingCount} ({fcfa(balance.pending)}). Elles sont déjà déduites du stock affiché.</p>}
      <p className="stock-balance-note">Solde actuel, toutes dates confondues. Pour chaque produit ci-dessus : disponible en réserve + confié au comptoir = total physique. Les valeurs ci-dessous sont celles du compte de ce gérant : les marchandises confiées augmentent son stock, le point de journée validé et les casses ou fuites au comptoir le diminuent, sans débit pour le gérant.</p>
    </> : <p className="stock-balance-note">Créez un compte gérant, puis confiez-lui les produits pour suivre la valeur de son stock ici.</p>}
  </section></HelpScope>;
}
