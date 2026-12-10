import { useEffect, useState } from 'react';
import { api, type Matter, type Role } from './api';
import type { Session } from './App';
import { PersonalTab } from './Personal';
import { branch, SectorSelect, useSectors, type Folder } from './folders';

type Tab = 'org' | 'cabinets' | 'matters' | 'users' | 'personal';
interface UserRow { id: string; email: string; name: string; role: Role; active: boolean }

export function Settings({ session, cabinets, matters, onChanged }: { session: Session; cabinets: Folder[]; matters: Matter[]; onChanged: () => void }) {
  const isAdmin = session.user.role === 'admin';
  const personal = session.org.edition === 'personal';
  const [tab, setTab] = useState<Tab>(personal ? 'personal' : isAdmin ? 'org' : 'matters');
  const tabs: Array<[Tab, string, boolean]> = [
    ['personal', 'Carpeta caliente y copias', personal],
    ['org', personal ? 'Datos' : 'Organización', isAdmin], ['cabinets', 'Archivadores', isAdmin], ['matters', session.org.labels.matters, true], ['users', 'Usuarios', isAdmin && !personal],
  ];
  return (
    <div className="settings">
      <h2>Ajustes</h2>
      <div className="tabs">{tabs.filter(t => t[2]).map(([k, label]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>)}</div>
      {tab === 'org' && <OrgTab session={session} onChanged={onChanged} />}
      {tab === 'personal' && <PersonalTab onChanged={onChanged} />}
      {tab === 'cabinets' && <CabinetsTab cabinets={cabinets} personal={personal} onChanged={onChanged} />}
      {tab === 'matters' && <MattersTab session={session} matters={matters} personal={personal} onChanged={onChanged} />}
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
  const sectors = useSectors();
  const [f, setF] = useState({ name: o.name, tax_id: o.tax_id, ai_mode: o.ai_mode, ai_threshold: o.ai_threshold, sector: o.sector, labels: o.labels });
  const { msg, save } = useSave();
  // Al cambiar de tipo se proponen sus nombres; las carpetas que ya existen no se tocan.
  const setSector = (sector: string) => setF({ ...f, sector, labels: sectors.find(x => x.id === sector)?.labels ?? f.labels });
  const setLabel = (k: keyof typeof f.labels) => (e: { target: { value: string } }) => setF({ ...f, labels: { ...f.labels, [k]: e.target.value } });
  return (
    <form className="card wide" onSubmit={e => { e.preventDefault(); save(() => api.send('PATCH', '/api/org', f)).then(ok => ok && onChanged()); }}>
      <label>Nombre<input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
      <label>NIF/CIF propio <small className="muted">— aparece en todas tus facturas, así que no se usa para aprender emisores</small>
        <input value={f.tax_id} onChange={e => setF({ ...f, tax_id: e.target.value })} /></label>
      <label>Tipo de organización<SectorSelect value={f.sector} onChange={setSector} /></label>
      <p className="muted small">Cambiar el tipo solo cambia los nombres de abajo; tus carpetas se quedan como están.</p>
      <div className="grid2">
        <label>Cómo llamas a cada expediente<input required value={f.labels.matter} onChange={setLabel('matter')} placeholder="Asunto, Obra, Proyecto…" /></label>
        <label>En plural<input required value={f.labels.matters} onChange={setLabel('matters')} /></label>
        <label>Rótulo del cliente<input required value={f.labels.client} onChange={setLabel('client')} placeholder="Cliente, Promotor, Paciente…" /></label>
        <label>Ejemplo de referencia<input value={f.labels.example} onChange={setLabel('example')} /></label>
      </div>
      <label className="check"><input type="checkbox" checked={f.labels.show} onChange={e => setF({ ...f, labels: { ...f.labels, show: e.target.checked } })} /> Mostrar en el menú lateral: {f.labels.matters}</label>
      {o.edition !== 'personal' && <><label>Clasificación
        <select value={f.ai_mode} onChange={e => setF({ ...f, ai_mode: e.target.value as 'rules' | 'mixed' })}>
          <option value="rules">Solo reglas y palabras clave (nada sale de DocuOrd)</option>
          <option value="mixed" disabled={!o.ai_available}>Mixta: reglas y, si dudan, Claude con datos personales ocultos{!o.ai_available && ' (no configurada)'}</option>
        </select>
      </label></>}
      <label>Seguridad mínima para archivar sin preguntar
        <select value={f.ai_threshold} onChange={e => setF({ ...f, ai_threshold: Number(e.target.value) })}>
          <option value={0.7}>70 % (recomendado)</option>
          <option value={0.85}>85 %</option>
          <option value={0.95}>95 %</option>
          <option value={1}>Revisar siempre todo</option>
        </select>
      </label>
      {o.edition !== 'personal' && <p className="muted small">En modo mixto, los archivadores y {o.labels.matters.toLowerCase()} marcados como «excluidos de la IA» nunca se envían, y cada envío queda en el registro de auditoría con lo que se ocultó.</p>}
      <button className="primary">Guardar</button> {msg && <span className="muted">{msg}</span>}
    </form>
  );
}

function CabinetsTab({ cabinets, personal, onChanged }: { cabinets: Folder[]; personal: boolean; onChanged: () => void }) {
  const blank = { id: '', name: '', retention_years: 6 as number | null, ai_excluded: false, keywords: '', parent_id: '' };
  const [edit, setEdit] = useState<typeof blank | null>(null);
  const [del, setDel] = useState<{ folder: Folder; moveTo: string } | null>(null);
  const [sugg, setSugg] = useState<{ documents: number; suggestions: Array<{ keyword: string; docs: number; total: number }> } | null>(null);
  const [suggBusy, setSuggBusy] = useState(false);
  const suggest = async (id: string) => {
    setSuggBusy(true);
    try { setSugg(await api.get(`/api/cabinets/${id}/suggest`)); } finally { setSuggBusy(false); }
  };
  const addKeyword = (k: string) => {
    if (!edit) return;
    const list = edit.keywords.split(',').map(x => x.trim()).filter(Boolean);
    if (!list.includes(k)) setEdit({ ...edit, keywords: [...list, k].join(', ') });
    setSugg(s => s && { ...s, suggestions: s.suggestions.filter(x => x.keyword !== k) });
  };
  const { msg, save } = useSave();
  const submit = async () => {
    if (!edit) return;
    const body = {
      name: edit.name, retention_years: edit.retention_years, ai_excluded: edit.ai_excluded, parent_id: edit.parent_id || null,
      keywords: edit.keywords.split(',').map(k => k.trim()).filter(k => k.length >= 2),
    };
    if (await save(() => edit.id ? api.send('PATCH', `/api/cabinets/${edit.id}`, body) : api.send('POST', '/api/cabinets', body))) { setEdit(null); onChanged(); }
  };
  const startDelete = (c: Folder) => {
    setEdit(null);
    if (c.count === 0 && !c.hasChildren) {
      if (confirm(`¿Borrar «${c.path}»?`)) save(() => api.send('DELETE', `/api/cabinets/${c.id}`), 'Borrado').then(onChanged);
      return;
    }
    // Por defecto, sus documentos van al archivador padre (o a «Por confirmar» si no tiene).
    setDel({ folder: c, moveTo: c.parent_id ?? 'inbox' });
  };
  const doDelete = async () => {
    if (!del) return;
    const q = del.folder.count > 0 ? `?moveTo=${del.moveTo}` : '';
    if (await save(() => api.send('DELETE', `/api/cabinets/${del.folder.id}${q}`), 'Borrado')) { setDel(null); onChanged(); }
  };
  // Al editar no se puede elegir como padre el propio archivador ni sus subcarpetas.
  const excluded = edit?.id ? branch(cabinets, edit.id) : new Set<string>();
  return (
    <div>
      <p className="muted small">Las subcarpetas heredan las palabras clave de su carpeta y ganan cuando además coinciden las suyas. Para una carpeta por persona o empresa, pon su DNI o NIF entre las palabras clave: todo lo que lo lleve irá a esa carpeta, sea del tipo que sea, y dentro a la subcarpeta que corresponda (Facturas, Recibos…). Al abrir una carpeta ves también lo que hay en sus subcarpetas. Para llenar una carpeta nueva: selecciona documentos en la lista y usa «Mover a…», arrástralos a la carpeta del menú, o entra en ella y sube los archivos ahí. Cuando tenga unos cuantos, pulsa «Editar» y DocuOrd te propondrá palabras clave.</p>
      <table className="list">
        <thead><tr><th>Archivador</th><th>Conservar</th>{!personal && <th>IA</th>}<th>Palabras clave</th><th /></tr></thead>
        <tbody>{cabinets.map(c => (
          <tr key={c.id}>
            <td className="indent" style={{ paddingLeft: 12 + c.depth * 18 }}>{c.depth > 0 && <span className="muted">└ </span>}{c.name} <small className="muted">{c.count}</small></td>
            <td>{c.retention_years === null ? 'Siempre' : `${c.retention_years} años`}</td>
            {!personal && <td>{c.ai_excluded ? <span className="badge rechazado">Excluido</span> : 'Permitida'}</td>}
            <td className="small">{c.keywords.join(', ') || <span className="muted">—</span>}</td>
            <td style={{ whiteSpace: 'nowrap' }}>
              <button className="link" onClick={() => { setDel(null); setSugg(null); setEdit({ ...c, keywords: c.keywords.join(', '), parent_id: c.parent_id ?? '' }); }}>Editar</button>
              {c.depth < 3 && <button className="link" onClick={() => { setDel(null); setEdit({ ...blank, parent_id: c.id, retention_years: c.retention_years, ai_excluded: c.ai_excluded }); }}>+ Subcarpeta</button>}
              <button className="link" onClick={() => startDelete(c)}>Borrar</button></td>
          </tr>))}</tbody>
      </table>
      {!edit && !del && <button onClick={() => setEdit(blank)}>Nuevo archivador</button>} {msg && <span className="muted">{msg}</span>}
      {edit && <form className="card wide" onSubmit={e => { e.preventDefault(); submit(); }}>
        <h4>{edit.id ? 'Editar archivador' : edit.parent_id ? 'Nueva subcarpeta' : 'Nuevo archivador'}</h4>
        <label>Nombre<input required autoFocus value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></label>
        <label>Dentro de
          <select value={edit.parent_id} onChange={e => setEdit({ ...edit, parent_id: e.target.value })}>
            <option value="">— Ninguno (carpeta principal) —</option>
            {cabinets.filter(c => !excluded.has(c.id) && c.depth < 3).map(c => <option key={c.id} value={c.id}>{c.path}</option>)}
          </select>
        </label>
        <div className="row tight">
          <label>Años de conservación<input type="number" min={0} max={100} disabled={edit.retention_years === null} value={edit.retention_years ?? ''} onChange={e => setEdit({ ...edit, retention_years: Number(e.target.value) })} /></label>
          <label className="check"><input type="checkbox" checked={edit.retention_years === null} onChange={e => setEdit({ ...edit, retention_years: e.target.checked ? null : 6 })} /> Indefinido (para siempre)</label>
        </div>
        {edit.retention_years === null && <p className="muted small">Sus documentos no aparecerán nunca en «Plazo de conservación cumplido». DocuOrd nunca borra nada por su cuenta, tenga el plazo que tenga.</p>}
        {!personal && <label className="check"><input type="checkbox" checked={edit.ai_excluded} onChange={e => setEdit({ ...edit, ai_excluded: e.target.checked })} /> Excluido de la IA: lo que parezca de este archivador nunca se envía a Claude</label>}
        <label>Palabras clave, separadas por comas<textarea rows={3} value={edit.keywords} onChange={e => setEdit({ ...edit, keywords: e.target.value })} /></label>
        {edit.id && <div>
          {!sugg && <button type="button" disabled={suggBusy} onClick={() => suggest(edit.id)}>{suggBusy ? 'Buscando…' : '✨ Proponer palabras clave a partir de sus documentos'}</button>}
          {sugg && sugg.documents < 2 && <p className="muted small">Hacen falta al menos 2 documentos con texto en esta carpeta para proponer palabras clave. Ahora tiene {sugg.documents}.</p>}
          {sugg && sugg.documents >= 2 && sugg.suggestions.length === 0 && <p className="muted small">No hay más palabras que se repitan en sus documentos y no en los demás.</p>}
          {sugg && sugg.suggestions.length > 0 && <>
            <p className="muted small">Pulsa las que quieras añadir (entre paréntesis, en cuántos de sus {sugg.documents} documentos aparece):</p>
            <div className="chips">{sugg.suggestions.map(x => <button type="button" key={x.keyword} className="chip" onClick={() => addKeyword(x.keyword)}>+ {x.keyword}<small>({x.docs})</small></button>)}</div>
          </>}
        </div>}
        <div className="row"><button className="primary">Guardar</button><button type="button" onClick={() => setEdit(null)}>Cancelar</button></div>
      </form>}
      {del && <form className="card wide folder-dialog" onSubmit={e => { e.preventDefault(); doDelete(); }}>
        <h4>Borrar «{del.folder.path}»</h4>
        {del.folder.count > 0 && <label>Tiene {del.folder.count} documento{del.folder.count > 1 ? 's' : ''}. Moverlos a
          <select value={del.moveTo} onChange={e => setDel({ ...del, moveTo: e.target.value })}>
            <option value="inbox">Por confirmar</option>
            {cabinets.filter(c => c.id !== del.folder.id).map(c => <option key={c.id} value={c.id}>{c.path}</option>)}
          </select>
        </label>}
        {del.folder.hasChildren && <p className="muted small">Sus subcarpetas no se borran: suben un nivel{del.folder.parent_id ? ` y quedan dentro de «${cabinets.find(c => c.id === del.folder.parent_id)?.path}»` : ' y pasan a ser carpetas principales'}.</p>}
        <p className="muted small">Lo que DocuOrd ha aprendido para esta carpeta pasa a la de destino.</p>
        <div className="row"><button className="danger">Borrar{del.folder.count > 0 ? ' y mover' : ''}</button><button type="button" onClick={() => setDel(null)}>Cancelar</button></div>
      </form>}
    </div>
  );
}

function MattersTab({ session, matters, personal, onChanged }: { session: Session; matters: Matter[]; personal: boolean; onChanged: () => void }) {
  const canEdit = session.user.role !== 'lector';
  const isAdmin = session.user.role === 'admin' && !personal;
  const L = session.org.labels;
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
      <p className="muted small">Si la referencia o el {L.client.toLowerCase()} aparecen en un documento, DocuOrd lo asigna automáticamente. Solo se pueden borrar los que no tienen documentos; los demás se cierran.</p>
      <table className="list">
        <thead><tr><th>Referencia</th><th>{L.matter}</th><th>{L.client}</th>{!personal && <th>Acceso</th>}<th /></tr></thead>
        <tbody>{matters.map(m => (
          <tr key={m.id} className={m.closed ? 'muted' : ''}>
            <td>{m.reference}</td><td>{m.title}{m.closed && ' (cerrado)'}</td><td>{m.client_name || '—'}</td>
            {!personal && <td className="small">{m.restricted ? `Restringido (${m.members.length})` : 'Todo el equipo'}{m.ai_excluded && ' · sin IA'}</td>}
            <td>{canEdit && <button className="link" onClick={() => setEdit({ ...m })}>Editar</button>}
              {isAdmin && m.restricted && <button className="link" onClick={() => setMembers({ matter: m, ids: m.members })}>Miembros</button>}
              {canEdit && m.count === 0 && <button className="link" onClick={() => confirm(`¿Borrar «${m.reference} · ${m.title}»?`) && save(() => api.send('DELETE', `/api/matters/${m.id}`), 'Borrado').then(ok => ok && onChanged())}>Borrar</button>}</td>
          </tr>))}</tbody>
      </table>
      {canEdit && !edit && <button onClick={() => setEdit(blank)}>Añadir {L.matter.toLowerCase()}</button>} {msg && <span className="muted">{msg}</span>}
      {edit && <form className="card wide" onSubmit={e => { e.preventDefault(); submit(); }}>
        <h4>{edit.id ? `Editar ${L.matter.toLowerCase()}` : `Añadir ${L.matter.toLowerCase()}`}</h4>
        <div className="grid2">
          <label>Referencia<input required value={edit.reference} onChange={e => setEdit({ ...edit, reference: e.target.value })} placeholder={L.example} /></label>
          <label>{L.client}<input value={edit.client_name} onChange={e => setEdit({ ...edit, client_name: e.target.value })} /></label>
        </div>
        <label>Título<input required value={edit.title} onChange={e => setEdit({ ...edit, title: e.target.value })} /></label>
        {!personal && <label className="check"><input type="checkbox" checked={edit.restricted} onChange={e => setEdit({ ...edit, restricted: e.target.checked })} /> Restringido: solo sus miembros y los administradores lo ven</label>}
        {!personal && <label className="check"><input type="checkbox" checked={edit.ai_excluded} onChange={e => setEdit({ ...edit, ai_excluded: e.target.checked })} /> Excluido de la IA</label>}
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
