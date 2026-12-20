import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react';
import type { ReactElement, ReactNode, InputHTMLAttributes, SelectHTMLAttributes, WheelEvent, KeyboardEvent } from 'react';
import { X, ArrowUpRight, LoaderCircle, Search, Inbox, ChevronDown } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { initials } from '../lib/format';
import { ActionButton, HelpScope, HelpTip, useHelpSection } from './Help';
import type { ActionProps } from './Help';
import { errorHelp, fieldHelp, sectionForTitle, statHelp } from '../lib/help';
import { useStore } from '../store';
import { busyProblem, problemForError } from '../lib/action-feedback';
import type { ActionProblem, Blockage } from '../lib/action-feedback';
import { requestResolution, useActionFeedback } from './ActionFeedback';

export function Button({ children, variant = 'primary', icon: Icon, className = '', ...props }: ActionProps & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; icon?: LucideIcon }) {
  return <ActionButton className={`button button-${variant} ${className}`} {...props}>{Icon && <Icon size={16} strokeWidth={1.8} />}{children}</ActionButton>;
}
export function Badge({ children, tone = 'green', dot = false }: { children: ReactNode; tone?: 'green' | 'orange' | 'red' | 'gray' | 'blue'; dot?: boolean }) { return <span className={`badge badge-${tone}`}>{dot && <i />}{children}</span>; }
export function Avatar({ name, color = '#dbe8df', size = 'md' }: { name: string; color?: string; size?: 'sm' | 'md' | 'lg' }) { return <span className={`avatar avatar-${size}`} style={{ backgroundColor: color }}>{initials(name)}</span>; }
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const id = useId();
  const section = useHelpSection();
  const control = isValidElement(children) ? cloneElement(children as ReactElement<{ id?: string; 'aria-labelledby'?: string; 'aria-describedby'?: string; 'data-field-label'?: string }>, { id, 'aria-labelledby': `${id}-label`, 'aria-describedby': hint ? `${id}-hint` : undefined, 'data-field-label': label }) : children;
  return <div className="field"><div className="field-heading"><label className="field-label" htmlFor={id} id={`${id}-label`}>{label}</label><HelpTip content={fieldHelp(label, section, hint)} /></div>{control}{hint && <small id={`${id}-hint`}>{hint}</small>}</div>;
}
function NumberInput({ value, onChange, required, min, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value'> & { value: number }) {
  const [draft, setDraft] = useState({ value, text: value === 0 ? '' : String(value) });
  // Keep the typed text (including an explicit zero), and follow calculated values from the form.
  if (!Object.is(value, draft.value)) setDraft({ value, text: value === 0 ? '' : String(value) });
  // An empty field represents zero only when zero is allowed by its existing minimum.
  const emptyZero = value === 0 && (min === undefined || Number(min) <= 0);
  return <input {...props} min={min} required={required && !emptyZero} value={draft.text} onChange={event => {
    const text = event.currentTarget.value;
    setDraft({ value: Number(text), text });
    onChange?.(event);
  }} />;
}
type ControlFeedback = { blocked?: Blockage; 'data-field-label'?: string };
function LockedControl({ children, label, blocked }: { children: ReactNode; label: string; blocked?: Blockage }) {
  return <span className="locked-control">{children}<ActionButton type="button" help={false} className="locked-control-trigger" aria-label={`Pourquoi le champ « ${label} » est verrouillé`} blocked={blocked || busyProblem} /></span>;
}
export function Input({ blocked, ...props }: InputHTMLAttributes<HTMLInputElement> & ControlFeedback) {
  const section = useHelpSection();
  // Numeric values are entered deliberately; scrolling must never step them.
  const manualProps = props.type === 'number' ? {
    ...props,
    onWheel: (event: WheelEvent<HTMLInputElement>) => {
      if (event.currentTarget === document.activeElement) event.currentTarget.blur();
      props.onWheel?.(event);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') event.preventDefault();
      props.onKeyDown?.(event);
    },
  } : props;
  const control = props.type === 'number' && typeof props.value === 'number' && !props.readOnly
    ? <NumberInput className="input" {...manualProps} value={props.value} />
    : <input className="input" {...manualProps} />;
  const input = props.disabled ? <LockedControl label={props['data-field-label'] || props['aria-label'] || 'ce champ'} blocked={blocked}>{control}</LockedControl> : control;
  return !props['aria-labelledby'] && props['aria-label'] ? <span className="input-control">{input}<HelpTip content={fieldHelp(props['aria-label'], section)} /></span> : input;
}
export function Select({ children, blocked, ...props }: SelectHTMLAttributes<HTMLSelectElement> & ControlFeedback) { const section = useHelpSection(); const select = <span className="select-wrap"><select className="input" {...props}>{children}</select><ChevronDown size={15} /></span>; return <span className="select-control">{props.disabled ? <LockedControl label={props['data-field-label'] || props['aria-label'] || 'ce champ'} blocked={blocked}>{select}</LockedControl> : select}{!props['aria-labelledby'] && props['aria-label'] && <HelpTip content={fieldHelp(props['aria-label'], section)} />}</span>; }
export function SearchInput({ value, onChange, placeholder = 'Rechercher…' }: { value: string; onChange: (value: string) => void; placeholder?: string }) { const section = useHelpSection(); return <div className="search-field"><Search size={17} /><input aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} />{value && <button type="button" aria-label="Effacer la recherche" onClick={() => onChange('')}><X size={15} /></button>}<HelpTip content={fieldHelp(placeholder, section)} /></div>; }
export function Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) { return <div className="empty"><span className="empty-icon"><Inbox size={28} /></span><h3>{title}</h3><p>{text}</p>{children}</div>; }
export function SectionTitle({ title, description, action }: { title: string; description?: string; action?: ReactNode }) { return <div className="section-title"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{action}</div>; }
export function PageTitle({ eyebrow, title, description, actions }: { eyebrow?: string; title: string; description: string; actions?: ReactNode }) { return <div className="page-title"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1><p>{description}</p></div>{actions && <div className="page-actions">{actions}</div>}</div>; }
export function Stat({ label, value, unit = 'FCFA', change, note, icon: Icon, color = 'green', spark }: { label: string; value: string; unit?: string; change?: string; note?: string; icon: LucideIcon; color?: string; spark?: number[] }) {
  const section = useHelpSection();
  return <div className={`stat-card stat-${color}`}><div className="stat-top"><span>{label}</span><HelpTip content={statHelp(label, section)} /><span className={`stat-icon tint-${color}`}><Icon size={18} strokeWidth={1.7} /></span></div><div className="stat-value">{value}<span>{unit}</span></div><div className="stat-bottom"><span>{change && <b className={`change ${color === 'orange' ? 'warn' : ''}`}><ArrowUpRight size={13} />{change}</b>}{note && <small>{note}</small>}</span>{spark && <svg viewBox="0 0 90 28" className="sparkline" aria-hidden="true"><path d={`M ${spark.map((x, i) => `${i * 90 / Math.max(1, spark.length - 1)},${28 - x}`).join(' L ')}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>}</div></div>;
}
export function Modal({ title, description, children, onClose, wide = false, className = '' }: { title: string; description?: string; children: ReactNode; onClose: () => void; wide?: boolean; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null); const id = useId();
  const parentSection = useHelpSection();
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); const old = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { dialog?.close(); document.body.style.overflow = old; }; }, []);
  return <HelpScope value={sectionForTitle(title, parentSection)}><dialog ref={ref} aria-labelledby={id} className={`modal ${wide ? 'modal-wide' : ''} ${className}`} onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose(); } }}><div className="modal-heading"><div><h2 id={id}>{title}</h2>{description && <p>{description}</p>}</div><button type="button" className="icon-button" aria-label="Fermer" onClick={onClose}><X size={20} /></button></div>{children}</dialog></HelpScope>;
}
export function FormFooter({ busy, onClose, label = 'Enregistrer', blocked }: { busy: boolean; onClose: () => void; label?: string; blocked?: Blockage }) { return <div className="form-footer"><Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Annuler</Button><Button type="submit" disabled={busy} blocked={busy ? busyProblem : blocked} icon={busy ? LoaderCircle : undefined}>{busy ? 'Enregistrement…' : label}</Button></div>; }
export function ErrorMessage({ error, variant = 'form', children, problems }: { error: string; variant?: 'form' | 'banner'; children?: ReactNode; problems?: ActionProblem[] }) {
  const section = useHelpSection();
  const { profile } = useStore();
  const explain = useActionFeedback();
  if (!error) return null;
  const guidance = problems?.length ? problems : [problemForError(error, section, profile?.role === 'admin')];
  const action = guidance.find(problem => problem.action)?.action;
  return <div className={variant === 'banner' ? 'status-banner error-banner' : 'form-error-wrap'}><div className={variant === 'banner' ? 'error-banner-message' : 'form-error'}><span role="alert">{error}</span><HelpTip key={error} content={errorHelp(error, section)} /></div><div className="error-corrections"><strong>Pour continuer</strong><ul>{guidance.flatMap(problem => problem.steps).map((step, index) => <li key={index}>{step}</li>)}</ul></div><div className="error-resolution"><Button type="button" variant="ghost" help={false} onClick={event => explain('Résoudre ce problème', guidance, event.currentTarget)}>Comprendre et résoudre</Button>{action && <Button type="button" variant="secondary" help={false} onClick={() => requestResolution(action.target)}>{action.label}</Button>}</div>{children}</div>;
}
