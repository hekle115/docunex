import { useCallback, useEffect, useState } from 'react';
import { api, fmtDateTime } from './api';

interface Entry { id: number; action: string; target_type: string | null; target_id: string | null; detail: Record<string, unknown>; ip: string | null; created_at: string; user_name: string | null }

const LABEL: Record<string, string> = {
  'sesion.inicio': 'Inicio de sesión', 'sesion.fallida': 'Intento de acceso fallido', 'documento.crear': 'Documento creado',
  'documento.abrir': 'Ficha consultada', 'documento.ver': 'Documento visto', 'documento.descargar': 'Documento descargado',
  'documento.cambiar': 'Documento modificado', 'documento.mover': 'Documentos movidos', 'documento.reclasificar': 'Volver a clasificar', 'documento.estado': 'Cambio de estado', 'documento.version': 'Nueva versión',
  'documento.borrar': 'Documento borrado', 'organizacion.crear': 'Organización creada', 'organizacion.cambiar': 'Ajustes cambiados',
  'usuario.crear': 'Usuario creado', 'usuario.cambiar': 'Usuario modificado', 'asunto.crear': 'Asunto creado', 'asunto.cambiar': 'Asunto modificado', 'asunto.borrar': 'Asunto borrado',
  'asunto.miembros': 'Miembros del asunto', 'archivador.crear': 'Archivador creado', 'archivador.cambiar': 'Archivador modificado', 'archivador.borrar': 'Archivador borrado', 'ia.envio': 'Envío a la IA', 'ia.error': 'Error de la IA',
};

export function Audit({ personal = false }: { personal?: boolean }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [action, setAction] = useState('');
  const [more, setMore] = useState(true);
  const load = useCallback(async (before?: number) => {
    const p = new URLSearchParams({ limit: '100' });
    if (action) p.set('action', action);
    if (before) p.set('before', String(before));
    const r = await api.get<{ entries: Entry[] }>(`/api/audit?${p}`);
    setEntries(prev => before ? [...prev, ...r.entries] : r.entries);
    setMore(r.entries.length === 100);
  }, [action]);
  useEffect(() => { load(); }, [load]);
  return (
    <div>
      <div className="toolbar">
        <h2>{personal ? 'Actividad' : 'Registro de auditoría'}</h2>
        <select value={action} onChange={e => setAction(e.target.value)}>
          <option value="">Todo</option>
          <option value="documento.">Documentos</option>
          {!personal && <option value="ia.">Envíos a la IA</option>}
          {!personal && <option value="sesion.">Accesos</option>}
          {!personal && <option value="usuario.">Usuarios</option>}
        </select>
      </div>
      <table className="list">
        <thead><tr><th>Fecha</th>{!personal && <th>Usuario</th>}<th>Acción</th><th>Detalle</th>{!personal && <th>IP</th>}</tr></thead>
        <tbody>{entries.map(e => (
          <tr key={e.id}>
            <td className="small">{fmtDateTime(e.created_at)}</td>{!personal && <td>{e.user_name ?? '—'}</td>}
            <td>{LABEL[e.action] ?? e.action}</td>
            <td className="small mono">{Object.keys(e.detail).length ? JSON.stringify(e.detail) : e.target_id ?? ''}</td>
            {!personal && <td className="small muted">{e.ip}</td>}
          </tr>))}</tbody>
      </table>
      {more && entries.length > 0 && <button onClick={() => load(entries.at(-1)!.id)}>Cargar más</button>}
    </div>
  );
}
