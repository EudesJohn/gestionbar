import { useState } from 'react';
import { BookOpen, Download, Lightbulb, Search, X } from 'lucide-react';
import { guideSections } from '../lib/help';
import { Modal } from './ui';

const searchable = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function UserManual({ initialSection = 'start', close, legacy = false }: { initialSection?: string; close: () => void; legacy?: boolean }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(initialSection);
  const results = guideSections.filter(chapter => searchable([chapter.title, chapter.summary, ...chapter.steps, ...chapter.checks, chapter.example].join(' ')).includes(searchable(query.trim())));
  const chapter = results.find(item => item.id === selected) || results[0];
  return <Modal title="Manuel d’utilisation" description="Chaque écran, chaque étape et les bons réflexes pour votre bar." wide onClose={close}>
    <div className="manual-intro"><span className="manual-emblem"><BookOpen size={24} /></span><div><strong>Un guide pour toute l’équipe</strong><p>Choisissez un chapitre ou recherchez un mot. Les petites ampoules vous expliquent aussi chaque action directement sur la page.</p></div></div>
    {legacy && <p className="manual-version-note">Certaines fonctions détaillées ci-dessous apparaîtront après activation de la nouvelle version de votre établissement. Pour la saisie actuelle en montants, consultez aussi le <a href="/guide-administrateur.pdf" target="_blank" rel="noopener noreferrer">guide de la version précédente</a>.</p>}
    <div className="manual-toolbar"><label className="manual-search"><Search size={18} aria-hidden="true" /><input type="search" aria-label="Rechercher dans le manuel" placeholder="Ex. : dépôt, salaire, inventaire…" value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Effacer la recherche du manuel" onClick={() => setQuery('')}><X size={17} /></button>}</label><a className="button button-secondary" href="/manuel-utilisation.pdf" target="_blank" rel="noopener noreferrer"><Download size={16} />Manuel PDF</a></div>
    <p className="manual-result-count" role="status">{results.length} chapitre{results.length > 1 ? 's' : ''}{query && ` pour « ${query} »`}</p>
    <div className="manual-layout"><nav className="manual-chapters" aria-label="Chapitres du manuel">{results.map((item, index) => <button type="button" key={item.id} aria-current={chapter?.id === item.id ? 'page' : undefined} onClick={() => setSelected(item.id)}><span>{String(index + 1).padStart(2, '0')}</span>{item.title}</button>)}</nav>
      {chapter ? <article className="manual-article" key={chapter.id}><div className="manual-chapter-heading"><span>MODE D’EMPLOI</span><h3>{chapter.title}</h3><p>{chapter.summary}</p></div><p className="manual-roles"><strong>Qui peut le faire ?</strong> {chapter.roles}</p><ol>{chapter.steps.map(step => <li key={step}>{step}</li>)}</ol><aside className="manual-example"><Lightbulb size={19} /><p><strong>Exemple concret</strong>{chapter.example}</p></aside><div className="manual-checks"><h4>À vérifier</h4><ul>{chapter.checks.map(check => <li key={check}>{check}</li>)}</ul></div></article> : <div className="manual-no-results"><BookOpen size={28} /><h3>Aucun chapitre trouvé</h3><p>Essayez un autre mot : stock, remboursement, connexion ou salaire.</p><button type="button" className="button button-secondary" onClick={() => setQuery('')}>Voir tous les chapitres</button></div>}
    </div>
  </Modal>;
}
