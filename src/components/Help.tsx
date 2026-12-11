import { Children, createContext, isValidElement, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { BookOpen, Lightbulb, X } from 'lucide-react';
import { actionHelp } from '../lib/help';
import type { HelpContent } from '../lib/help';
import { busyProblem, invalidFieldProblem, problemsOf } from '../lib/action-feedback';
import type { Blockage } from '../lib/action-feedback';
import { useActionFeedback } from './ActionFeedback';

const HelpContext = createContext('start');
export const HelpScope = HelpContext.Provider;
export const useHelpSection = () => useContext(HelpContext);
export function openManual(section = 'start') {
  window.dispatchEvent(new CustomEvent('comptoir:manual', { detail: { section } }));
}

export function HelpTip({ content }: { content: HelpContent }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  useLayoutEffect(() => {
    if (!opened || !trigger.current || !popover.current) return;
    const place = () => {
      const anchor = trigger.current!.getBoundingClientRect();
      const panel = popover.current!;
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      panel.style.left = `${Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12))}px`;
      const below = anchor.bottom + 8;
      panel.style.top = `${Math.max(12, Math.min(below + height <= window.innerHeight - 12 ? below : anchor.top - height - 8, window.innerHeight - height - 12))}px`;
    };
    place();
    const close = () => popover.current?.hidePopover();
    window.addEventListener('resize', close);
    // Scrolling within a long explanation must remain possible.
    const onScroll = (event: Event) => { if (!popover.current?.contains(event.target as Node)) close(); };
    document.addEventListener('scroll', onScroll, true);
    return () => { window.removeEventListener('resize', close); document.removeEventListener('scroll', onScroll, true); };
  }, [opened]);
  return <span className="help-tip">
    <button ref={trigger} type="button" className="help-light" aria-label={`Aide : ${content.title}`} aria-expanded={opened} aria-controls={id} aria-haspopup="dialog" popoverTarget={id} title={`Aide : ${content.title}`}><Lightbulb size={15} aria-hidden="true" /></button>
    <div ref={popover} id={id} popover="auto" role="dialog" aria-label={`Explication : ${content.title}`} className="help-popover" onToggle={event => setOpened(event.newState === 'open')}>
      <div className="help-popover-heading"><Lightbulb size={18} aria-hidden="true" /><strong>{content.title}</strong><button type="button" className="help-close" aria-label="Fermer l’aide" popoverTarget={id} popoverTargetAction="hide"><X size={17} /></button></div>
      <p>{content.body}</p>
      {content.details && <dl className="help-details">{content.details.map(detail => <div key={detail.label}><dt>{detail.label}</dt><dd>{detail.value}</dd></div>)}</dl>}
      {content.example && <p className="help-example">Exemple : {content.example}</p>}
      <button type="button" className="help-manual-link" onClick={() => { popover.current?.hidePopover(); openManual(content.section); }}><BookOpen size={15} />Lire ce chapitre du manuel</button>
    </div>
  </span>;
}

export function HelpDisclosure({ title, children, className = '', help }: { title: string; children: ReactNode; className?: string; help: string; }) {
  const section = useHelpSection();
  return <div className="help-disclosure"><details className={className}><summary>{title}</summary>{children}</details><HelpTip content={{ title, body: help, section }} /></div>;
}

function textOf(children: ReactNode): string {
  return Children.toArray(children).map(child => {
    if (typeof child === 'string' || typeof child === 'number') return String(child);
    if (isValidElement<{ children?: ReactNode }>(child)) return textOf(child.props.children);
    return '';
  }).filter(Boolean).join(' ').trim();
}

export type ActionProps = ButtonHTMLAttributes<HTMLButtonElement> & { help?: string | HelpContent | false; blocked?: Blockage };
export function ActionButton({ children, help, disabled, blocked, onClick, ...props }: ActionProps) {
  const section = useHelpSection();
  const explain = useActionFeedback();
  const label = props['aria-label'] || props.title || textOf(children);
  const problems = problemsOf(blocked);
  if (disabled && !problems.length) problems.push(busyProblem);
  const unavailable = problems.length > 0;
  const button = <button {...props} aria-disabled={unavailable || undefined} aria-haspopup={unavailable ? 'dialog' : props['aria-haspopup']} data-blocked={unavailable || undefined} onClick={event => {
    if (unavailable) { event.preventDefault(); event.stopPropagation(); explain(label || 'Cette action', problems, event.currentTarget); return; }
    const form = event.currentTarget.form;
    if (form && (props.type === 'submit' || !props.type) && !form.noValidate && !props.formNoValidate) {
      const invalid = Array.from(form.elements).find((control): control is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement => (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) && control.willValidate && !control.validity.valid);
      if (invalid) { event.preventDefault(); explain(label || 'Enregistrer', [invalidFieldProblem(invalid)], event.currentTarget); return; }
    }
    onClick?.(event);
  }}>{children}</button>;
  if (help === false || !label) return button;
  const content = typeof help === 'object' ? help : help ? { title: label, body: help, section } : actionHelp(label, section);
  return <span className="help-action">{button}<HelpTip content={content} /></span>;
}

export function useManualRequest(onOpen: (section: string) => void) {
  const callback = useRef(onOpen);
  callback.current = onOpen;
  useEffect(() => {
    const open = (event: Event) => callback.current((event as CustomEvent<{ section: string }>).detail?.section || 'start');
    window.addEventListener('comptoir:manual', open);
    return () => window.removeEventListener('comptoir:manual', open);
  }, []);
}
