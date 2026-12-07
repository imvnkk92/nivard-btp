import { useRef, useState } from 'react';
import { api } from './api';
import { errorText, toast } from './ui';

interface Report { dryRun: boolean; committed: boolean; created: number; updated?: number; skipped?: { row: string; message: string }[]; errors: { row: string; sheet?: string; message: string }[]; errorCount: number }

/** Import en deux temps : simulation (rapport détaillé), puis validation. Rien n'est écrit tant qu'il reste une erreur. */
export default function ImportDialog({ url, label, help, onDone, onClose }: { url: string; label: string; help: React.ReactNode; onDone: () => void; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const send = async (dryRun: boolean) => {
    if (!file) return;
    const fd = new FormData(); fd.append('file', file);
    setBusy(true);
    try {
      const r = await api.post<Report>(`${url}?dryRun=${dryRun ? 1 : 0}`, fd);
      setReport(r);
      if (r.committed) { toast.ok(`Import terminé : ${r.created} créé(s)${r.updated !== undefined ? `, ${r.updated} mis à jour` : ''}.`); onDone(); onClose(); }
    } catch (e) { toast.err(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={label}>
        <h2>{label}</h2>
        <div className="muted small">{help}</div>
        <div className="actions" style={{ margin: '12px 0' }}>
          <input ref={ref} type="file" accept=".xlsx,.csv" hidden onChange={(e) => { setFile(e.target.files?.[0] ?? null); setReport(null); }} />
          <button className="btn" onClick={() => ref.current?.click()}>Choisir un fichier (.xlsx ou .csv)</button>
          {file && <span className="muted">{file.name}</span>}
        </div>
        {report && (
          <div className="import-report">
            <p><strong>Simulation :</strong> {report.created} à créer{report.updated !== undefined && <>, {report.updated} à mettre à jour</>}
              {report.skipped?.length ? <>, {report.skipped.length} doublon(s) ignoré(s)</> : null}, <strong className={report.errorCount ? 'text-err' : 'text-ok'}>{report.errorCount} erreur(s)</strong>.</p>
            {report.errorCount > 0 && <p className="alert err">Corrigez le fichier puis relancez : aucun enregistrement n'est fait tant qu'il reste une erreur.</p>}
            {[...report.errors.map((e) => ({ ...e, err: true })), ...(report.skipped ?? []).map((e) => ({ ...e, err: false }))].length > 0 && (
              <div className="table-wrap report-list"><table className="table compact"><thead><tr><th>Ligne</th><th>Détail</th></tr></thead><tbody>
                {report.errors.map((e, i) => <tr key={'e' + i}><td>{e.sheet ? `${e.sheet} ` : ''}{e.row}</td><td className="text-err">{e.message}</td></tr>)}
                {report.skipped?.map((e, i) => <tr key={'s' + i}><td>{e.row}</td><td className="muted">{e.message}</td></tr>)}
              </tbody></table></div>
            )}
          </div>
        )}
        <div className="actions end">
          <button className="btn ghost" onClick={onClose}>Fermer</button>
          <button className="btn" disabled={!file || busy} onClick={() => send(true)}>{busy ? 'Analyse…' : 'Analyser le fichier'}</button>
          <button className="btn primary" disabled={!report || report.errorCount > 0 || busy || report.created + (report.updated ?? 0) === 0} onClick={() => send(false)}>Valider l'import</button>
        </div>
      </div>
    </div>
  );
}
