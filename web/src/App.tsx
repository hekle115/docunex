import { useCallback, useEffect, useState, type DragEvent } from 'react';
import { api, ApiError, type Cabinet, type Matter, type Org, type User } from './api';
import { Login } from './Login';
import { Documents } from './Documents';
import { Settings } from './Settings';
import { Audit } from './Audit';
import { Setup, Unlock, type HotStatus } from './Personal';
import { folderTree } from './folders';

export type View =
  | { page: 'docs'; cabinet?: string; matter?: string; expired?: boolean }
  | { page: 'settings' }
  | { page: 'audit' };

export interface Session { user: User; org: Org }

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [edition, setEdition] = useState<{ edition: 'cloud' | 'personal'; needsSetup: boolean; locked?: boolean } | null>(null);
  const [hot, setHot] = useState<HotStatus | null>(null);
  const [incoming, setIncoming] = useState(0);
  const [view, setView] = useState<View>({ page: 'docs', cabinet: 'inbox' });
  const [cabinets, setCabinets] = useState<Cabinet[]>([]);
  const [inbox, setInbox] = useState(0);
  const [matters, setMatters] = useState<Matter[]>([]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [dropOn, setDropOn] = useState<string | null>(null);

  const loadMe = useCallback(() => {
    api.get<{ edition: 'cloud' | 'personal'; needsSetup: boolean; locked?: boolean }>('/api/edition').then(setEdition);
    api.get<Session>('/api/me').then(setSession).catch(e => {
      if (e instanceof ApiError && e.status === 401) setSession(null); else throw e;
    });
  }, []);
  const refreshNav = useCallback(() => {
    api.get<{ cabinets: Cabinet[]; inbox: number }>('/api/cabinets').then(r => { setCabinets(r.cabinets); setInbox(r.inbox); });
    api.get<{ matters: Matter[] }>('/api/matters').then(r => setMatters(r.matters));
  }, []);

  useEffect(loadMe, [loadMe]);
  useEffect(() => { if (session) refreshNav(); }, [session, refreshNav]);
  // Edición personal: estado de la carpeta caliente en la barra lateral, y refresco cuando entra algo.
  useEffect(() => {
    if (session?.org.edition !== 'personal') return;
    let last = -1;
    const poll = () => api.get<{ hot: HotStatus }>('/api/personal').then(r => {
      setHot(r.hot);
      if (last !== -1 && r.hot.processed !== last) { refreshNav(); setIncoming(n => n + 1); }
      last = r.hot.processed;
    }).catch(() => undefined);
    poll();
    const t = setInterval(poll, 5000);
    return () => clearInterval(t);
  }, [session, refreshNav]);

  if (session === undefined || edition === null) return <div className="center muted">Cargando…</div>;
  if (session === null && edition.edition === 'personal') {
    return edition.needsSetup ? <Setup onDone={loadMe} />
      : edition.locked ? <Unlock onDone={loadMe} />
      : <div className="center muted">La sesión ha caducado. Cierra Docunex (Archivo → Salir) y vuelve a abrirlo.</div>;
  }
  if (session === null) return <Login onDone={loadMe} />;
  const personal = session.org.edition === 'personal';

  const logout = async () => { await api.send('POST', '/api/logout'); setSession(null); };
  const isAdmin = session.user.role === 'admin';
  const openMatters = matters.filter(m => !m.closed);
  const labels = session.org.labels;
  const canMove = session.user.role !== 'lector';
  const folders = folderTree(cabinets);
  // Una subcarpeta se oculta si alguno de sus padres está plegado.
  const hidden = (id: string | null): boolean => {
    for (let p = cabinets.find(c => c.id === id)?.parent_id; p; p = cabinets.find(c => c.id === p)?.parent_id) if (closed.has(p)) return true;
    return false;
  };
  // Arrastrar documentos de la lista a una carpeta del menú.
  const DOCS = 'application/x-docunex-ids';
  const dropProps = (target: string) => canMove ? {
    onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes(DOCS)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropOn(target); } },
    onDragLeave: () => setDropOn(d => d === target ? null : d),
    onDrop: async (e: DragEvent) => {
      setDropOn(null);
      const raw = e.dataTransfer.getData(DOCS);
      if (!raw) return;
      e.preventDefault();
      await api.send('POST', '/api/documents/move', { ids: JSON.parse(raw), cabinetId: target === 'inbox' ? null : target });
      refreshNav(); setIncoming(n => n + 1);
    },
  } : {};
  const toggle = (id: string) => setClosed(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const is = (v: Partial<View>) => JSON.stringify({ ...view }) === JSON.stringify({ page: 'docs', ...v });

  return (
    <div className="shell">
      <div className="brand"><div>Docunex<small>Document Management Platform</small></div></div>
      <header className="top">
        <div className="org-name">{session.org.name}</div>
        {personal ? <div className="who">{session.user.name}</div> : <div className="who">
          {session.user.name} · {session.user.role}
          <button className="link light" onClick={logout}>Salir</button>
        </div>}
      </header>
      <nav className="side">
        <button className={`nav inbox ${is({ cabinet: 'inbox' }) ? 'on' : ''} ${dropOn === 'inbox' ? 'drop' : ''}`} {...dropProps('inbox')} onClick={() => setView({ page: 'docs', cabinet: 'inbox' })}>
          Por confirmar {inbox > 0 && <b className="pill">{inbox}</b>}
        </button>
        <button className={`nav ${is({}) ? 'on' : ''}`} onClick={() => setView({ page: 'docs' })}>Todos los documentos</button>
        <h4>Archivadores</h4>
        {folders.filter(c => !hidden(c.id)).map(c => (
          <div key={c.id} className="tree-row" style={{ paddingLeft: c.depth * 14 }}>
            {c.hasChildren
              ? <button className="caret" aria-label={closed.has(c.id) ? 'Desplegar' : 'Plegar'} onClick={() => toggle(c.id)}>{closed.has(c.id) ? '▸' : '▾'}</button>
              : <span className="caret" />}
            <button className={`nav ${is({ cabinet: c.id }) ? 'on' : ''} ${dropOn === c.id ? 'drop' : ''}`} {...dropProps(c.id)} onClick={() => setView({ page: 'docs', cabinet: c.id })}>
              {c.name} <small>{c.total}</small>
            </button>
          </div>
        ))}
        {(labels.show || openMatters.length > 0) && <>
          <h4>{labels.matters}</h4>
          {openMatters.length === 0 && <p className="muted small">Créalos en Ajustes</p>}
          {openMatters.map(m => (
            <button key={m.id} className={`nav ${is({ matter: m.id }) ? 'on' : ''}`} onClick={() => setView({ page: 'docs', matter: m.id })} title={m.title}>
              {m.restricted && '🔒 '}{m.reference} <small>{m.count}</small>
            </button>
          ))}
        </>}
        <h4>Gestión</h4>
        {isAdmin && <button className={`nav ${is({ expired: true }) ? 'on' : ''}`} onClick={() => setView({ page: 'docs', expired: true })}>Plazo de conservación cumplido</button>}
        <button className={`nav ${view.page === 'settings' ? 'on' : ''}`} onClick={() => setView({ page: 'settings' })}>Ajustes</button>
        {isAdmin && <button className={`nav ${view.page === 'audit' ? 'on' : ''}`} onClick={() => setView({ page: 'audit' })}>{personal ? 'Actividad' : 'Registro de auditoría'}</button>}
        {personal && hot && <button className="hot-status" onClick={() => setView({ page: 'settings' })} title={hot.dir ?? ''}>
          <span className={`dot ${hot.error ? 'bad' : hot.running ? 'ok' : ''}`} />
          {hot.error ? 'Carpeta caliente: no accesible' : hot.running ? 'Carpeta caliente activa' : 'Carpeta caliente desactivada'}
        </button>}
      </nav>
      <main className="main">
        {view.page === 'docs' && <Documents key={JSON.stringify(view)} view={view} incoming={incoming} session={session} cabinets={folders} matters={matters} onChanged={refreshNav} />}
        {view.page === 'settings' && <Settings session={session} cabinets={folders} matters={matters} onChanged={() => { refreshNav(); loadMe(); }} />}
        {view.page === 'audit' && <Audit personal={personal} />}
      </main>
    </div>
  );
}
