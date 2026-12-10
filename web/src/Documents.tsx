import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { api, fmtDate, fmtEuro, STATUS_LABEL, type DocRow, type Matter, type Status } from './api';
import type { Session, View } from './App';
import { DocumentPanel } from './DocumentPanel';
import type { Folder } from './folders';

interface UploadResult { filename: string; status: 'created' | 'duplicate'; cabinetId?: string | null; classifiedBy?: string }

export function Documents({ view, incoming, session, cabinets, matters, onChanged }: {
  view: Extract<View, { page: 'docs' }>; incoming: number; session: Session; cabinets: Folder[]; matters: Matter[]; onChanged: () => void;
}) {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [drag, setDrag] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [moveTo, setMoveTo] = useState('');
  // Dentro de un archivador, lo que se sube se queda en él.
  const into = view.cabinet && view.cabinet !== 'inbox' ? cabinets.find(c => c.id === view.cabinet) : undefined;
  const fileInput = useRef<HTMLInputElement>(null);
  const canEdit = session.user.role !== 'lector';

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (view.cabinet) p.set('cabinet', view.cabinet);
    if (view.matter) p.set('matter', view.matter);
    if (view.expired) p.set('expired', '1');
    if (q.trim()) p.set('q', q.trim());
    if (status) p.set('status', status);
    p.set('limit', '100');
    const r = await api.get<{ total: number; documents: DocRow[] }>(`/api/documents?${p}`);
    setDocs(r.documents); setTotal(r.total);
    setChecked(prev => new Set([...prev].filter(id => r.documents.some(d => d.id === id))));
  }, [view, q, status]);

  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  // Han entrado documentos por la carpeta caliente: se recarga la lista.
  useEffect(() => { if (incoming) load(); }, [incoming, load]);

  async function upload(files: File[]) {
    if (!files.length || !canEdit) return;
    setBusy(true); setNotice('');
    try {
      const r = await api.upload<{ results: UploadResult[] }>(into ? `/api/documents?cabinet=${into.id}` : '/api/documents', files);
      const created = r.results.filter(x => x.status === 'created');
      const filed = created.filter(x => x.cabinetId).length;
      const inbox = created.length - filed;
      const dup = r.results.length - created.length;
      setNotice([filed && `${filed} archivado${filed > 1 ? 's' : ''}${into ? ` en «${into.path}»` : ''}`, inbox && `${inbox} por confirmar`, dup && `${dup} duplicado${dup > 1 ? 's' : ''} (ya existía${dup > 1 ? 'n' : ''})`].filter(Boolean).join(' · '));
      await load(); onChanged();
    } catch (e) { setNotice((e as Error).message); } finally { setBusy(false); }
  }

  async function move(ids: string[], cabinetId: string | null) {
    try {
      const r = await api.send<{ moved: number }>('POST', '/api/documents/move', { ids, cabinetId });
      const dest = cabinetId ? `«${cabinets.find(c => c.id === cabinetId)?.path}»` : '«Por confirmar»';
      setNotice(`${r.moved} documento${r.moved === 1 ? '' : 's'} movido${r.moved === 1 ? '' : 's'} a ${dest}. Docunex aprende de cada uno.`);
      setChecked(new Set()); setMoveTo('');
      await load(); onChanged();
    } catch (e) { setNotice((e as Error).message); }
  }
  const toggle = (id: string) => setChecked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allChecked = docs.length > 0 && docs.every(d => checked.has(d.id));
  const isFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');

  const cabName = (id: string | null) => cabinets.find(c => c.id === id)?.path;
  const heading = view.expired ? 'Plazo de conservación cumplido'
    : view.cabinet === 'inbox' ? 'Por confirmar'
    : view.cabinet ? cabName(view.cabinet)
    : view.matter ? (() => { const m = matters.find(x => x.id === view.matter); return m ? `${m.reference} · ${m.title}` : session.org.labels.matter; })()
    : 'Todos los documentos';

  return (
    <div className={`docs ${drag ? 'drag' : ''}`}
      onDragOver={e => { if (canEdit && isFiles(e)) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={() => setDrag(false)}
      onDrop={e => { if (!isFiles(e)) return; e.preventDefault(); setDrag(false); upload([...e.dataTransfer.files]); }}>
      <div className="toolbar">
        <h2>{heading} <small className="muted">{total}</small></h2>
        <input className="search" placeholder="Buscar en el texto de los documentos…" value={q} onChange={e => setQ(e.target.value)} />
        <select value={status} onChange={e => setStatus(e.target.value as Status | '')}>
          <option value="">Todos los estados</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {canEdit && <>
          <button className="primary" disabled={busy} title={into ? `Se guardan directamente en «${into.path}»` : 'Docunex los clasifica solo'}
            onClick={() => fileInput.current?.click()}>{busy ? 'Procesando…' : into ? 'Subir aquí' : 'Subir documentos'}</button>
          <input ref={fileInput} type="file" multiple hidden onChange={e => { upload([...(e.target.files ?? [])]); e.target.value = ''; }} />
        </>}
      </div>
      {view.cabinet === 'inbox' && <p className="hint">Documentos que el sistema no ha podido archivar con seguridad. Ábrelos, revisa la sugerencia y elige su archivador: Docunex aprende de cada corrección.</p>}
      {notice && <p className="notice">{notice}</p>}
      {canEdit && checked.size > 0 && <div className="bulk">
        <b>{checked.size} seleccionado{checked.size > 1 ? 's' : ''}</b>
        <select value={moveTo} onChange={e => setMoveTo(e.target.value)}>
          <option value="">Mover a…</option>
          <option value="inbox">Por confirmar</option>
          {cabinets.map(c => <option key={c.id} value={c.id}>{c.path}</option>)}
        </select>
        <button className="primary" disabled={!moveTo} onClick={() => move([...checked], moveTo === 'inbox' ? null : moveTo)}>Mover</button>
        <button className="link" onClick={() => setChecked(new Set())}>Quitar selección</button>
        <span className="muted small">También puedes arrastrarlos a una carpeta del menú.</span>
      </div>}
      {docs.length === 0 ? (
        <div className="empty">{q ? 'Ningún documento coincide con la búsqueda.'
          : canEdit && into ? <>Esta carpeta está vacía. Arrastra archivos aquí para guardarlos en ella, o selecciona documentos en «Todos los documentos» y muévelos aquí.</>
          : canEdit ? 'No hay documentos. Arrastra archivos aquí o pulsa «Subir documentos».' : 'No hay documentos.'}</div>
      ) : (
        <table className="list">
          <thead><tr>{canEdit && <th className="check-col"><input type="checkbox" aria-label="Seleccionar todos" checked={allChecked}
            onChange={() => setChecked(allChecked ? new Set() : new Set(docs.map(d => d.id)))} /></th>}<th>Documento</th><th>Archivador</th><th>Estado</th><th>Fecha</th><th className="num">Importe</th></tr></thead>
          <tbody>
            {docs.map(d => (
              <tr key={d.id} className={`${selected === d.id ? 'sel' : ''} ${checked.has(d.id) ? 'checked' : ''}`} onClick={() => setSelected(d.id)}
                draggable={canEdit} onDragStart={e => {
                  const ids = checked.has(d.id) ? [...checked] : [d.id];
                  e.dataTransfer.setData('application/x-docunex-ids', JSON.stringify(ids));
                  e.dataTransfer.effectAllowed = 'move';
                }}>
                {canEdit && <td className="check-col" onClick={e => e.stopPropagation()}>
                  <input type="checkbox" aria-label={`Seleccionar ${d.title}`} checked={checked.has(d.id)} onChange={() => toggle(d.id)} /></td>}
                <td>
                  <div className="title">{d.title}</div>
                  <div className="muted small">{d.filename}{d.source === 'carpeta' && ' · carpeta caliente'}{d.classified_by === 'ai' && ' · clasificado con IA'}</div>
                  {d.snippet && <div className="snippet small">{d.snippet}</div>}
                </td>
                <td>{d.cabinet_id ? cabName(d.cabinet_id) : d.suggested_cabinet_id
                  ? <span className="muted">¿{cabName(d.suggested_cabinet_id)}? <small>{Math.round((d.confidence ?? 0) * 100)} %</small></span>
                  : <span className="muted">Sin sugerencia</span>}</td>
                <td><span className={`badge ${d.status}`}>{STATUS_LABEL[d.status]}</span></td>
                <td>{fmtDate(d.doc_date ?? d.created_at)}</td>
                <td className="num">{fmtEuro(d.fields.importe)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {selected && <DocumentPanel id={selected} session={session} cabinets={cabinets} matters={matters}
        onClose={() => setSelected(null)} onChanged={() => { load(); onChanged(); }} />}
    </div>
  );
}
