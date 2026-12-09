import { useEffect, useState } from 'react';
import { api, type Cabinet, type Matter, type Role } from './api';
import type { Session } from './App';

type Tab = 'org' | 'cabinets' | 'matters' | 'users';
interface UserRow { id: string; email: string; name: string; role: Role; active: boolean }

export function Settings({ session, cabinets, matters, onChanged }: { session: Session; cabinets: Cabinet[]; matters: Matter[]; onChanged: () => void }) {
  const isAdmin = session.user.role === 'admin';
  const [tab, setTab] = useState<Tab>(isAdmin ? 'org' : 'matters');
  const tabs: Array<[Tab, string, boolean]> = [
    ['org', 'Organización', isAdmin], ['cabinets', 'Archivadores', isAdmin], ['matters', 'Asuntos', true], ['users', 'Usuarios', isAdmin],
  ];
  return (
    <div className="settings">
      <h2>Ajustes</h2>
      <div className="tabs">{tabs.filter(t => t[2]).map(([k, label]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>)}</div>
      {tab === 'org' && <OrgTab session={session} onChanged={onChanged} />}
      {tab === 'cabinets' && <CabinetsTab cabinets={cabinets} onChanged={onChanged} />}
      {tab === 'matters' && <MattersTab session={session} matters={matters} onChanged={onChanged} />}
      {tab === 'users' && <UsersTab session={session} />}
    </div>
  );
}

function useSave() {
  const [msg, setMsg] = useState('');
  const save = async (fn: () => Promise<unknown>, ok = 'Guardado') => {
    setMsg('');
    try { await fn(); setMsg(ok); return true; } catch (e) { setMsg((e as Error).message); return false; }
  };
  return { msg, save };
}

function OrgTab({ session, onChanged }: { session: Session; onChanged: () => void }) {
  const o = session.org;
  const [f, setF] = useState({ name: o.name, tax_id: o.tax_id, ai_mode: o.ai_mode, ai_threshold: o.ai_threshold });
  const { msg, save } = useSave();
  return (
    <form className="card wide" onSubmit={e => { e.preventDefault(); save(() => api.send('PATCH', '/api/org', f)).then(ok => ok && onChanged()); }}>
      <label>Nombre<input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
      <label>NIF/CIF propio <small className="muted">— aparece en todas tus facturas, así que no se usa para aprender emisores</small>
        <input value={f.tax_id} onChange={e => setF({ ...f, tax_id: e.target.value })} /></label>
      <label>Clasificación
        <select value={f.ai_mode} onChange={e => setF({ ...f, ai_mode: e.target.value as 'rules' | 'mixed' })}>
          <option value="rules">Solo reglas y palabras clave (nada sale de Legajo)</option>
          <option value="mixed" disabled={!o.ai_available}>Mixta: reglas y, si dudan, Claude con datos personales ocultos{!o.ai_available && ' (no configurada)'}</option>
        </select>
      </label>
      <label>Seguridad mínima para archivar sin preguntar
        <select value={f.ai_threshold} onChange={e => setF({ ...f, ai_threshold: Number(e.target.value) })}>
          <option value={0.7}>70 % (recomendado)</option>
          <option value={0.85}>85 %</option>
          <option value={0.95}>95 %</option>
          <option value={1}>Revisar siempre todo</option>
        </select>
      </label>
      <p className="muted small">En modo mixto, los archivadores y asuntos marcados como «excluidos de la IA» nunca se envían, y cada envío queda en el registro de auditoría con lo que se ocultó.</p>
      <button className="primary">Guardar</button> {msg && <span className="muted">{msg}</span>}
    </form>
  );
}

function CabinetsTab({ cabinets, onChanged }: { cabinets: Cabinet[]; onChanged: () => void }) {
  const blank = { id: '', name: '', retention_years: 6, ai_excluded: false, keywords: '' };
  const [edit, setEdit] = useState<typeof blank | null>(null);
  const { msg, save } = useSave();
  const submit = async () => {
    if (!edit) return;
    const body = { name: edit.name, retention_years: edit.retention_years, ai_excluded: edit.ai_excluded, keywords: edit.keywords.split(',').map(k => k.trim()).filter(k => k.length >= 2) };
    if (await save(() => edit.id ? api.send('PATCH', `/api/cabinets/${edit.id}`, body) : api.send('POST', '/api/cabinets', body))) { setEdit(null); onChanged(); }
  };
  return (
    <div>
      <table className="list">
        <thead><tr><th>Archivador</th><th>Conservar</th><th>IA</th><th>Palabras clave</th><th /></tr></thead>
        <tbody>{cabinets.map(c => (
          <tr key={c.id}>
            <td>{c.name} <small className="muted">{c.count}</small></td><td>{c.retention_years} años</td>
            <td>{c.ai_excluded ? <span className="badge rechazado">Excluido</span> : 'Permitida'}</td>
            <td className="small">{c.keywords.join(', ') || <span className="muted">—</span>}</td>
            <td><button className="link" onClick={() => setEdit({ ...c, keywords: c.keywords.join(', ') })}>Editar</button>
              {c.count === 0 && <button className="link" onClick={() => confirm(`¿Borrar «${c.name}»?`) && save(() => api.send('DELETE', `/api/cabinets/${c.id}`), 'Borrado').then(onChanged)}>Borrar</button>}</td>
          </tr>))}</tbody>
      </table>
      {!edit && <button onClick={() => setEdit(blank)}>Nuevo archivador</button>} {msg && <span className="muted">{msg}</span>}
      {edit && <form className="card wide" onSubmit={e => { e.preventDefault(); submit(); }}>
        <h4>{edit.id ? 'Editar archivador' : 'Nuevo archivador'}</h4>
        <label>Nombre<input required value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></label>
        <label>Años de conservación<input type="number" min={0} max={100} value={edit.retention_years} onChange={e => setEdit({ ...edit, retention_years: Number(e.target.value) })} /></label>
        <label className="check"><input type="checkbox" checked={edit.ai_excluded} onChange={e => setEdit({ ...edit, ai_excluded: e.target.checked })} /> Excluido de la IA: lo que parezca de este archivador nunca se envía a Claude</label>
        <label>Palabras clave, separadas por comas<textarea rows={3} value={edit.keywords} onChange={e => setEdit({ ...edit, keywords: e.target.value })} /></label>
        <div className="row"><button className="primary">Guardar</button><button type="button" onClick={() => setEdit(null)}>Cancelar</button></div>
      </form>}
    </div>
  );
}

function MattersTab({ session, matters, onChanged }: { session: Session; matters: Matter[]; onChanged: () => void }) {
  const canEdit = session.user.role !== 'lector';
  const isAdmin = session.user.role === 'admin';
  const blank = { id: '', reference: '', title: '', client_name: '', restricted: false, ai_excluded: false, closed: false };
  const [edit, setEdit] = useState<typeof blank | null>(null);
  const [members, setMembers] = useState<{ matter: Matter; ids: string[] } | null>(null);
  const [users, setUsers] = useState<Array<{ id: string; name: string }>>([]);
  const { msg, save } = useSave();
  useEffect(() => { if (isAdmin) api.get<{ users: Array<{ id: string; name: string }> }>('/api/users').then(r => setUsers(r.users)); }, [isAdmin]);
  const submit = async () => {
    if (!edit) return;
    const { id, ...body } = edit;
    if (await save(() => id ? api.send('PATCH', `/api/matters/${id}`, body) : api.send('POST', '/api/matters', body))) { setEdit(null); onChanged(); }
  };
  return (
    <div>
      <p className="muted small">Si la referencia o el cliente de un asunto aparecen en un documento, Legajo lo asigna a ese asunto automáticamente.</p>
      <table className="list">
        <thead><tr><th>Referencia</th><th>Asunto</th><th>Cliente</th><th>Acceso</th><th /></tr></thead>
        <tbody>{matters.map(m => (
          <tr key={m.id} className={m.closed ? 'muted' : ''}>
            <td>{m.reference}</td><td>{m.title}{m.closed && ' (cerrado)'}</td><td>{m.client_name || '—'}</td>
            <td className="small">{m.restricted ? `Restringido (${m.members.length})` : 'Todo el equipo'}{m.ai_excluded && ' · sin IA'}</td>
            <td>{canEdit && <button className="link" onClick={() => setEdit({ ...m })}>Editar</button>}
              {isAdmin && m.restricted && <button className="link" onClick={() => setMembers({ matter: m, ids: m.members })}>Miembros</button>}</td>
          </tr>))}</tbody>
      </table>
      {canEdit && !edit && <button onClick={() => setEdit(blank)}>Nuevo asunto</button>} {msg && <span className="muted">{msg}</span>}
      {edit && <form className="card wide" onSubmit={e => { e.preventDefault(); submit(); }}>
        <h4>{edit.id ? 'Editar asunto' : 'Nuevo asunto'}</h4>
        <div className="grid2">
          <label>Referencia<input required value={edit.reference} onChange={e => setEdit({ ...edit, reference: e.target.value })} placeholder="2026/045" /></label>
          <label>Cliente<input value={edit.client_name} onChange={e => setEdit({ ...edit, client_name: e.target.value })} /></label>
        </div>
        <label>Título<input required value={edit.title} onChange={e => setEdit({ ...edit, title: e.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={edit.restricted} onChange={e => setEdit({ ...edit, restricted: e.target.checked })} /> Restringido: solo sus miembros y los administradores lo ven</label>
        <label className="check"><input type="checkbox" checked={edit.ai_excluded} onChange={e => setEdit({ ...edit, ai_excluded: e.target.checked })} /> Excluido de la IA</label>
        {edit.id && <label className="check"><input type="checkbox" checked={edit.closed} onChange={e => setEdit({ ...edit, closed: e.target.checked })} /> Cerrado</label>}
        <div className="row"><button className="primary">Guardar</button><button type="button" onClick={() => setEdit(null)}>Cancelar</button></div>
      </form>}
      {members && <form className="card wide" onSubmit={e => {
        e.preventDefault();
        save(() => api.send('PUT', `/api/matters/${members.matter.id}/members`, { userIds: members.ids })).then(ok => { if (ok) { setMembers(null); onChanged(); } });
      }}>
        <h4>Miembros de {members.matter.reference}</h4>
        {users.map(u => <label key={u.id} className="check"><input type="checkbox" checked={members.ids.includes(u.id)}
          onChange={e => setMembers({ ...members, ids: e.target.checked ? [...members.ids, u.id] : members.ids.filter(x => x !== u.id) })} /> {u.name}</label>)}
        <div className="row"><button className="primary">Guardar</button><button type="button" onClick={() => setMembers(null)}>Cancelar</button></div>
      </form>}
    </div>
  );
}

function UsersTab({ session }: { session: Session }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [f, setF] = useState({ email: '', name: '', role: 'editor' as Role, password: '' });
  const { msg, save } = useSave();
  const load = () => api.get<{ users: UserRow[] }>('/api/users').then(r => setUsers(r.users));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <table className="list">
        <thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Estado</th></tr></thead>
        <tbody>{users.map(u => (
          <tr key={u.id} className={u.active ? '' : 'muted'}>
            <td>{u.name}</td><td>{u.email}</td>
            <td><select value={u.role} onChange={e => save(() => api.send('PATCH', `/api/users/${u.id}`, { role: e.target.value })).then(load)}>
              <option value="admin">Administrador</option><option value="editor">Editor</option><option value="lector">Solo lectura</option></select></td>
            <td>{u.id === session.user.id ? 'Tú' : <button className="link" onClick={() => save(() => api.send('PATCH', `/api/users/${u.id}`, { active: !u.active })).then(load)}>{u.active ? 'Desactivar' : 'Reactivar'}</button>}</td>
          </tr>))}</tbody>
      </table>
      {msg && <p className="muted">{msg}</p>}
      <form className="card wide" onSubmit={e => { e.preventDefault(); save(() => api.send('POST', '/api/users', f), 'Usuario creado').then(ok => { if (ok) { setF({ ...f, email: '', name: '', password: '' }); load(); } }); }}>
        <h4>Nuevo usuario</h4>
        <div className="grid2">
          <label>Nombre<input required value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
          <label>Correo<input type="email" required value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></label>
          <label>Rol<select value={f.role} onChange={e => setF({ ...f, role: e.target.value as Role })}>
            <option value="editor">Editor</option><option value="lector">Solo lectura</option><option value="admin">Administrador</option></select></label>
          <label>Contraseña inicial<input type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></label>
        </div>
        <button className="primary">Crear usuario</button>
      </form>
    </div>
  );
}
