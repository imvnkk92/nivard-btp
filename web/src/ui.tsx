import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from './api';

export function Field({ label, error, hint, children, wide }: { label: string; error?: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={'field' + (wide ? ' wide' : '') + (error ? ' has-error' : '')}>
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

type Toast = { id: number; kind: 'ok' | 'err'; text: string };
let push: (t: Omit<Toast, 'id'>) => void = () => {};
export const toast = { ok: (text: string) => push({ kind: 'ok', text }), err: (text: string) => push({ kind: 'err', text }) };
export function errorText(e: unknown) { return e instanceof ApiError ? e.message : 'Erreur réseau : vérifiez la connexion.'; }

export function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    push = (t) => {
      const id = Date.now() + Math.random();
      setItems((s) => [...s, { ...t, id }]);
      setTimeout(() => setItems((s) => s.filter((x) => x.id !== id)), t.kind === 'err' ? 7000 : 3500);
    };
  }, []);
  return <div className="toasts" role="status" aria-live="polite">{items.map((t) => <div key={t.id} className={'toast ' + t.kind}>{t.text}</div>)}</div>;
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export const fieldErrors = (e: unknown) => Object.fromEntries((e instanceof ApiError ? e.fields : []).map((f) => [f.field, f.message]));

// ---------------------------------------------------------------- Composants communs (lots 3 à 7)
import { useCallback } from 'react';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="card-head"><h2>{title}</h2><button className="btn ghost small" onClick={onClose} aria-label="Fermer">✕</button></div>
        {children}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={value === k} className={'tab' + (value === k ? ' active' : '')} onClick={() => onChange(k)}>{l}</button>)}</div>;
}

export function Badge({ map, value }: { map: Record<string, [string, string]>; value: string | null | undefined }) {
  const m = value ? map[value] : undefined;
  return <span className={'badge ' + (m?.[1] ?? 'grey')}>{m?.[0] ?? value ?? '—'}</span>;
}

/** Chargement d'une ressource avec rechargement manuel. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): [T | null, () => void, string | null] {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { fn().then((d) => { setData(d); setErr(null); }).catch((e) => setErr(errorText(e))); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);
  return [data, load, err];
}

/** Bouton qui exécute une action asynchrone avec retour visuel et message. */
export function ActionButton({ action, children, className = 'btn', ok, confirmText, disabled }: { action: () => Promise<unknown>; children: ReactNode; className?: string; ok?: string; confirmText?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  return <button className={className} disabled={busy || disabled} onClick={async () => {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true);
    try { await action(); if (ok) toast.ok(ok); } catch (e) { toast.err(errorText(e)); } finally { setBusy(false); }
  }}>{busy ? '…' : children}</button>;
}

export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'ok' | 'warn' | 'err' }) {
  return <div className={'kpi' + (tone ? ' ' + tone : '')}><span className="kpi-label">{label}</span><strong className="kpi-value">{value}</strong>{sub && <span className="kpi-sub">{sub}</span>}</div>;
}
