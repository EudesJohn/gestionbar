import { useState } from 'react';
import { useStore } from '../store';
import type { Page } from '../types';
import type { ResolutionTarget } from '../lib/action-feedback';
import type { ModalState } from './Forms';
import { Forms } from './Forms';
import { HelpScope } from './Help';
import { Pages } from './Pages';
import { Modal } from './ui';
import { today } from '../lib/format';
import type { QuantityView } from './ProductStockOverview';

const labels: Partial<Record<Page, string>> = { manager: 'Compte du gérant', settings: 'Paramètres', stock: 'Stock & inventaire', products: 'Catalogue produits', team: 'Personnel', daily: 'Fiche du jour', debts: 'Dettes & manquants', payroll: 'Salaires', reports: 'Rapports', punishments: 'Punitions', corrections: 'Corrections · 5 h' };

// Keep the original screen mounted so a prerequisite never erases an unfinished form.
export function ResolutionWorkspace({ target, close, notify }: { target: ResolutionTarget; close: () => void; notify: (text: string) => void }) {
  const { profile, profiles } = useStore();
  const [date, setDate] = useState('date' in target && target.date || today());
  const [selectedManager, setManagerId] = useState('managerId' in target && target.managerId || profile?.id || '');
  const [quantityView, setQuantityView] = useState<QuantityView>({ period: 'day' });
  const [modal, setModal] = useState<ModalState | null>(null);
  if ('modal' in target) return <Forms modal={{ type: target.modal }} date={date} close={close} open={setModal} notify={notify} initialManagerId={target.managerId} />;
  if (!('page' in target)) return null;
  const managers = [...new Map([...(profile ? [profile] : []), ...profiles].map(account => [account.id, account])).values()].filter(account => account.role === 'manager' || account.id === profile?.id && account.role === 'admin');
  const managerId = profile?.role === 'manager' ? profile.id : selectedManager;
  return <HelpScope value={target.page}><Modal className="resolution-workspace" title={`Étape préalable · ${labels[target.page] || 'Gestion'}`} description="Effectuez la correction, puis fermez cette fenêtre pour retrouver votre saisie." onClose={close} wide>
    <div className="modal-body resolution-content"><Pages page={target.page} date={date} setDate={setDate} managerId={managerId} managers={managers} setManagerId={setManagerId} quantityView={quantityView} setQuantityView={setQuantityView} open={setModal} notify={notify} initialManagerOperation={target.managerAction} initialSettingsTab={target.settingsTab} /></div>
    <div className="form-footer"><button type="button" className="button button-secondary" onClick={close}>Revenir à ma saisie</button></div>
    {modal && <Forms modal={modal} date={date} close={() => setModal(null)} open={setModal} notify={notify} />}
  </Modal></HelpScope>;
}
