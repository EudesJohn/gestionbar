import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, CircleHelp, X } from 'lucide-react';
import type { ActionProblem, ResolutionTarget } from '../lib/action-feedback';
import { useStore } from '../store';

type Feedback = { action: string; problems: ActionProblem[]; trigger?: HTMLElement };
const FeedbackContext = createContext<(action: string, problems: ActionProblem[], trigger?: HTMLElement) => void>(() => undefined);
export const useActionFeedback = () => useContext(FeedbackContext);

export function requestResolution(target: ResolutionTarget) {
  if ('fieldId' in target) { requestAnimationFrame(() => document.getElementById(target.fieldId)?.focus()); return; }
  window.dispatchEvent(new CustomEvent('comptoir:resolve', { detail: target }));
}

export function useResolutionRequest(onRequest: (target: ResolutionTarget) => void) {
  const callback = useRef(onRequest);
  callback.current = onRequest;
  useEffect(() => {
    const resolve = (event: Event) => callback.current((event as CustomEvent<ResolutionTarget>).detail);
    window.addEventListener('comptoir:resolve', resolve);
    return () => window.removeEventListener('comptoir:resolve', resolve);
  }, []);
}

export function ActionFeedbackProvider({ children }: { children: ReactNode }) {
  const { profile } = useStore();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  useEffect(() => setFeedback(null), [profile?.id, profile?.role]);
  return <FeedbackContext.Provider value={(action, problems, trigger) => setFeedback({ action, problems, trigger })}>
    {children}
    {feedback && <FeedbackDialog feedback={feedback} close={() => setFeedback(null)} />}
  </FeedbackContext.Provider>;
}

function FeedbackDialog({ feedback, close }: { feedback: Feedback; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { element.close(); document.body.style.overflow = overflow; if (feedback.trigger?.isConnected) feedback.trigger.focus(); };
  }, [feedback]);
  return <dialog ref={dialog} className="modal action-feedback" aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={event => { event.preventDefault(); close(); }}>
    <div className="modal-heading"><div><h2 id={titleId}><CircleHelp size={22} aria-hidden="true" />Avant de continuer</h2><p id={descriptionId}>{feedback.action}</p></div><button type="button" className="icon-button" aria-label="Fermer l’explication" onClick={close}><X size={20} /></button></div>
    <div className="modal-body">{feedback.problems.map((problem, index) => <section className="action-problem" key={`${problem.title}-${index}`}>
      <h3>{problem.title}</h3><p>{problem.reason}</p>
      <strong className="action-next-step">Pour continuer</strong>
      <ol>{problem.steps.map((step, stepIndex) => <li key={stepIndex}>{step}</li>)}</ol>
      {problem.action && <button type="button" className="button button-primary" onClick={() => { close(); requestResolution(problem.action!.target); }}>{problem.action.label}<ArrowRight size={16} aria-hidden="true" /></button>}
    </section>)}</div>
    <div className="form-footer"><button type="button" className="button button-secondary" onClick={close}>Revenir à ma saisie</button></div>
  </dialog>;
}
