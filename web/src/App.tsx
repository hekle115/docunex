import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Cabinet, type Matter, type Org, type User } from './api';
import { Login } from './Login';
import { Documents } from './Documents';
import { Settings } from './Settings';
import { Audit } from './Audit';

export type View =
  | { page: 'docs'; cabinet?: string; matter?: string; expired?: boolean }
  | { page: 'settings' }
  | { page: 'audit' };

export interface Session { user: User; org: Org }

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [view, setView] = useState<View>({ page: 'docs', cabinet: 'inbox' });
  const [cabinets, setCabinets] = useState<Cabinet[]>([]);
  const [inbox, setInbox] = useState(0);
  const [matters, setMatters] = useState<Matter[]>([]);

  const loadMe = useCallback(() => {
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

  if (session === undefined) return <div className="center muted">Cargando…</div>;
  if (session === null) return <Login onDone={loadMe} />;

  const logout = async () => { await api.send('POST', '/api/logout'); setSession(null); };
  const isAdmin = session.user.role === 'admin';
  const openMatters = matters.filter(m => !m.closed);
  const is = (v: Partial<View>) => JSON.stringify({ ...view }) === JSON.stringify({ page: 'docs', ...v });

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">Legajo <span>{session.org.name}</span></div>
        <div className="who">
          {session.user.name} · {session.user.role}
          <button className="link light" onClick={logout}>Salir</button>
        </div>
      </header>
      <nav className="side">
        <button className={`nav inbox ${is({ cabinet: 'inbox' }) ? 'on' : ''}`} onClick={() => setView({ page: 'docs', cabinet: 'inbox' })}>
          Por confirmar {inbox > 0 && <b className="pill">{inbox}</b>}
        </button>
        <button className={`nav ${is({}) ? 'on' : ''}`} onClick={() => setView({ page: 'docs' })}>Todos los documentos</button>
        <h4>Archivadores</h4>
        {cabinets.map(c => (
          <button key={c.id} className={`nav ${is({ cabinet: c.id }) ? 'on' : ''}`} onClick={() => setView({ page: 'docs', cabinet: c.id })}>
            {c.name} <small>{c.count}</small>
          </button>
        ))}
        {(session.org.sector === 'despacho' || openMatters.length > 0) && <>
          <h4>Asuntos</h4>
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
        {isAdmin && <button className={`nav ${view.page === 'audit' ? 'on' : ''}`} onClick={() => setView({ page: 'audit' })}>Registro de auditoría</button>}
      </nav>
      <main className="main">
        {view.page === 'docs' && <Documents key={JSON.stringify(view)} view={view} session={session} cabinets={cabinets} matters={matters} onChanged={refreshNav} />}
        {view.page === 'settings' && <Settings session={session} cabinets={cabinets} matters={matters} onChanged={() => { refreshNav(); loadMe(); }} />}
        {view.page === 'audit' && <Audit />}
      </main>
    </div>
  );
}
