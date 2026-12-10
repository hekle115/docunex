import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fmtDate, fmtDateTime, fmtSize, STATUS_LABEL, type DocDetail, type Matter, type Status } from './api';
import type { Folder } from './folders';
import type { Session } from './App';

const NEXT: Record<Status, Array<{ to: Status; label: string; adminOnly?: boolean }>> = {
  borrador: [{ to: 'revision', label: 'Enviar a revisión' }],
  revision: [{ to: 'aprobado', label: 'Aprobar' }, { to: 'rechazado', label: 'Rechazar' }, { to: 'borrador', label: 'Devolver a borrador' }],
  rechazado: [{ to: 'borrador', label: 'Volver a borrador' }],
  aprobado: [{ to: 'revision', label: 'Reabrir', adminOnly: true }],
};

const EVENT_LABEL: Record<string, string> = { creado: 'Creado', cambio: 'Cambio', estado: 'Estado', version: 'Nueva versión' };

function describeEvent(kind: string, d: Record<string, unknown>): string {
  if (kind === 'creado') return `desde ${d.origen === 'upload' ? 'subida' : d.origen}; ${d.clasificado === 'ai' ? 'clasificado con IA' : 'clasificado por reglas'} (${Math.round(Number(d.confianza) * 100)} %). ${d.motivo ?? ''}`;
  if (kind === 'estado') return `${STATUS_LABEL[d.de as Status]} → ${STATUS_LABEL[d.a as Status]}${d.comentario ? `: «${d.comentario}»` : ''}`;
  if (kind === 'version') return `versión ${d.version} (${d.archivo})`;
  return Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
}

export function DocumentPanel({ id, session, cabinets, matters, onClose, onChanged }: {
  id: string; session: Session; cabinets: Folder[]; matters: Matter[]; onClose: () => void; onChanged: () => void;
}) {
  const [data, setData] = useState<DocDetail | null>(null);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [fields, setFields] = useState({ fecha: '', importe: '', base: '', iva: '', irpf: '', numero: '', emisor: '' });
  const [comment, setComment] = useState('');
  const [del, setDel] = useState<{ reason: string; retained: string } | null>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const canEdit = session.user.role !== 'lector';
  const isAdmin = session.user.role === 'admin';

  const load = useCallback(async () => {
    try {
      const r = await api.get<DocDetail>(`/api/documents/${id}`);
      setData(r); setTitle(r.document.title); setError('');
      const f = r.document.fields;
      const num = (n?: number) => n === undefined || n === null ? '' : n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
      setFields({ fecha: f.fecha ?? '', importe: num(f.importe), base: num(f.base), iva: num(f.iva), irpf: num(f.irpf), numero: f.numero ?? '', emisor: f.emisor ?? '' });
    } catch (e) { setError((e as Error).message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setError('');
    try { await fn(); await load(); onChanged(); } catch (e) { setError((e as Error).message); }
  }
  const patch = (body: Record<string, unknown>) => run(() => api.send('PATCH', `/api/documents/${id}`, body));

  if (!data) return <aside className="panel">{error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>}</aside>;
  const d = data.document;
  const suggested = d.classification?.sugerido ? cabinets.find(c => c.id === d.classification.sugerido) : undefined;
  const fileUrl = `/api/documents/${id}/file`;
  const mime = data.versions[0]?.mime ?? '';
  const previewable = ['application/pdf', 'text/plain'].includes(mime);
  const isImage = mime.startsWith('image/');

  return (
    <aside className="panel">
      <div className="panel-head">
        {canEdit ? <input className="title-input" value={title} onChange={e => setTitle(e.target.value)} onBlur={() => title !== d.title && patch({ title })} /> : <h3>{d.title}</h3>}
        <button className="link" onClick={onClose} aria-label="Cerrar">✕</button>
      </div>
      {error && <p className="error">{error}</p>}

      <section>
        <div className="grid2">
          <label>Archivador
            <select disabled={!canEdit} value={d.cabinet_id ?? ''} onChange={e => patch({ cabinetId: e.target.value || null })}>
              <option value="">Por confirmar</option>
              {cabinets.map(c => <option key={c.id} value={c.id}>{c.path}</option>)}
            </select>
          </label>
          <label>{session.org.labels.matter}
            <select disabled={!canEdit} value={d.matter_id ?? ''} onChange={e => patch({ matterId: e.target.value || null })}>
              <option value="">Ninguno</option>
              {matters.map(m => <option key={m.id} value={m.id}>{m.reference} · {m.title}</option>)}
            </select>
          </label>
        </div>
        {!d.cabinet_id && suggested && canEdit && (
          <div className="suggest">
            Sugerencia: <b>{suggested.path}</b> ({Math.round((d.confidence ?? 0) * 100)} %). {d.classification.motivo}
            <button className="small-btn" onClick={() => patch({ cabinetId: suggested.id })}>Confirmar</button>
          </div>
        )}
        {d.cabinet_id && <p className="muted small">
          {d.classified_by === 'manual' ? 'Archivado a mano' : `${d.classified_by === 'ai' ? 'Clasificado con IA' : 'Clasificado por reglas'} · ${Math.round((d.confidence ?? 0) * 100)} %`}
          {d.retain_until ? ` · Conservar hasta ${fmtDate(d.retain_until)}` : cabinets.find(c => c.id === d.cabinet_id)?.retention_years === null && ' · Se conserva siempre'}
        </p>}
      </section>

      <section>
        <h4>Datos</h4>
        <div className="grid2">
          <label>Fecha<input type="date" disabled={!canEdit} value={fields.fecha} onChange={e => setFields({ ...fields, fecha: e.target.value })} onBlur={() => patch({ fields: { fecha: fields.fecha || null } })} /></label>
          <label>Número<input disabled={!canEdit} value={fields.numero} onChange={e => setFields({ ...fields, numero: e.target.value })} onBlur={() => patch({ fields: { numero: fields.numero || null } })} /></label>
          <label className="span2">Emisor<input disabled={!canEdit} value={fields.emisor} onChange={e => setFields({ ...fields, emisor: e.target.value })} onBlur={() => patch({ fields: { emisor: fields.emisor || null } })} /></label>
          {([['base', 'Base imponible (€)'], ['iva', 'IVA (€)'], ...(fields.irpf ? [['irpf', 'Retención IRPF (€)']] : []), ['importe', 'Total (€)']] as Array<[MoneyKey, string]>).map(([k, label]) =>
            <label key={k}>{label}<input inputMode="decimal" disabled={!canEdit} value={fields[k]} onChange={e => setFields({ ...fields, [k]: e.target.value })}
              onBlur={() => patch({ fields: { [k]: toNumber(fields[k]) } })} /></label>)}
        </div>
        {d.fields.nif && <p className="muted small">NIF/CIF detectados: {d.fields.nif.join(', ')}</p>}
      </section>

      <section>
        <h4>Aprobación <span className={`badge ${d.status}`}>{STATUS_LABEL[d.status]}</span></h4>
        {canEdit && <>
          {d.status === 'revision' && <input placeholder="Comentario (obligatorio para rechazar)" value={comment} onChange={e => setComment(e.target.value)} />}
          <div className="row">
            {NEXT[d.status].filter(t => !t.adminOnly || isAdmin).map(t => (
              <button key={t.to} className={t.to === 'aprobado' ? 'primary' : ''}
                onClick={() => run(async () => { await api.send('POST', `/api/documents/${id}/status`, { status: t.to, comment }); setComment(''); })}>{t.label}</button>
            ))}
          </div>
        </>}
      </section>

      <section>
        <h4>Vista previa</h4>
        {isImage ? <img className="preview" src={fileUrl} alt={d.title} />
          : previewable ? <iframe className="preview" src={fileUrl} title="Vista previa" />
          : <p className="muted small">Sin vista previa para este tipo de archivo.</p>}
        <div className="row">
          <a className="btn" href={`${fileUrl}?download=1`}>Descargar</a>
          {canEdit && <>
            <button onClick={() => versionInput.current?.click()}>Subir nueva versión</button>
            <input ref={versionInput} type="file" hidden onChange={e => {
              const f = e.target.files?.[0]; e.target.value = '';
              if (f) run(() => api.upload(`/api/documents/${id}/versions`, [f]));
            }} />
          </>}
        </div>
        {!d.has_text && <p className="muted small">No se ha podido leer texto de este archivo (¿escaneo?). La búsqueda solo encontrará su título.</p>}
      </section>

      <section>
        <h4>Versiones</h4>
        <ul className="plain">
          {data.versions.map(v => (
            <li key={v.version}><a href={`${fileUrl}?version=${v.version}&download=1`}>v{v.version} · {v.filename}</a>
              <span className="muted small"> · {fmtSize(v.size_bytes)} · {fmtDateTime(v.created_at)}{v.user_name && ` · ${v.user_name}`}</span></li>
          ))}
        </ul>
      </section>

      <section>
        <h4>Historial</h4>
        <ul className="plain history">
          {data.events.map((e, i) => (
            <li key={i}><b>{EVENT_LABEL[e.kind] ?? e.kind}</b> {describeEvent(e.kind, e.detail)}
              <div className="muted small">{fmtDateTime(e.created_at)}{e.user_name && ` · ${e.user_name}`}</div></li>
          ))}
        </ul>
      </section>

      {isAdmin && <section>
        {!del ? <button className="danger" onClick={() => setDel({ reason: '', retained: '' })}>Borrar documento</button> : (
          <form className="delete-box" onSubmit={e => {
            e.preventDefault();
            const force = !!del.retained;
            run(async () => {
              try { await api.send('DELETE', `/api/documents/${id}`, { reason: del.reason, force }); }
              catch (err) {
                if ((err as { status?: number }).status !== 409) throw err;
                setDel({ ...del, retained: (err as Error).message });
                return;
              }
              onClose();
            });
          }}>
            <label>Motivo del borrado (queda en el registro)
              <input autoFocus required minLength={3} value={del.reason} onChange={e => setDel({ ...del, reason: e.target.value })} placeholder="Por ejemplo: duplicado, escaneo erróneo…" />
            </label>
            {del.retained && <p className="error small">{del.retained}</p>}
            <div className="row">
              <button type="submit" className="danger">{del.retained ? 'Borrar igualmente' : 'Borrar'}</button>
              <button type="button" onClick={() => setDel(null)}>Cancelar</button>
            </div>
          </form>
        )}
      </section>}
    </aside>
  );
}

type MoneyKey = 'base' | 'iva' | 'irpf' | 'importe';
/** «1.234,56», «1234,56» o «1234.56» → 1234.56; vacío → null. */
function toNumber(s: string): number | null {
  const t = s.replace(/[\s€]/g, '');
  if (!t) return null;
  const n = Number(/,/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
