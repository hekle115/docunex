import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, fmtDateTime } from './api';
import { SectorSelect } from './folders';
import { desktop, type DesktopBridge, type ShareInfo } from './desktop';

export interface HotStatus {
  dir: string | null; running: boolean; lastScan: string | null; processed: number; error: string | null;
  recent: Array<{ name: string; at: string; result: 'archivado' | 'por confirmar' | 'duplicado' | 'error'; error?: string; id?: string }>;
}
interface PersonalSettings { hotFolder: string; hotFolderEnabled: boolean; backupDir: string; backupEnabled: boolean; lastBackup: string | null; lastBackupError: string | null; keepOriginals: boolean }
interface PersonalState { settings: PersonalSettings; hot: HotStatus }

/** Primera vez que se abre Docunex en este equipo. */
export function Setup({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ name: '', orgName: '', sector: 'despacho' });
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    try { await api.send('POST', '/api/setup', f); onDone(); } catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <h1>Docunex</h1>
        <p className="tagline">Document Management Platform</p>
        <p className="muted">Bienvenido. Unos datos para empezar; todo se guarda solo en este equipo.</p>
        <label>Tu nombre<input required value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
        <label>Nombre de la empresa, despacho o centro<input required value={f.orgName} onChange={e => setF({ ...f, orgName: e.target.value })} /></label>
        <label>Tipo
          <SectorSelect value={f.sector} onChange={v => setF({ ...f, sector: v })} />
        </label>
        <p className="muted small">Según el tipo se crean unas carpetas iniciales con sus subcarpetas. Luego puedes crear, cambiar o borrar las que quieras.</p>
        {error && <p className="error">{error}</p>}
        <button className="primary">Empezar</button>
      </form>
    </div>
  );
}

const RESULT: Record<HotStatus['recent'][number]['result'], string> = { archivado: 'Archivado', 'por confirmar': 'Por confirmar', duplicado: 'Ya existía', error: 'Error' };

/** Ajustes de la carpeta caliente y de las copias de seguridad. */
export function PersonalTab({ onChanged }: { onChanged: () => void }) {
  const [st, setSt] = useState<PersonalState | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [autoStart, setAutoStart] = useState<boolean | null>(null);
  const d = desktop();

  const load = useCallback(() => api.get<PersonalState>('/api/personal').then(setSt), []);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  const [vault, setVault] = useState<{ encrypted: boolean; code: string | null } | null>(null);
  useEffect(() => { api.get<{ encrypted: boolean; code: string | null }>('/api/personal/vault').then(setVault).catch(() => setVault(null)); }, []);
  useEffect(() => { d?.getAutoStart().then(setAutoStart); }, [d]);

  async function save(patch: Partial<PersonalSettings>) {
    setMsg('');
    try { setSt(await api.send<PersonalState>('PATCH', '/api/personal', patch)); setMsg('Guardado'); } catch (e) { setMsg((e as Error).message); }
  }
  async function pick(key: 'hotFolder' | 'backupDir') {
    const dir = await d?.pickFolder(st?.settings[key]);
    if (dir) save({ [key]: dir });
  }
  async function act(name: string, fn: () => Promise<string>) {
    setBusy(name); setMsg('');
    try { setMsg(await fn()); await load(); onChanged(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  }
  if (!st) return <p className="muted">Cargando…</p>;
  const s = st.settings, h = st.hot;

  return (
    <div>
      <div className="card wide">
        <h4>Carpeta caliente</h4>
        <p className="muted small">Configura la copiadora para que guarde los escaneos (PDF) en esta carpeta, o arrastra archivos a ella. Docunex los lee, también los escaneados, y los archiva solo. Los originales pasan a la subcarpeta «Procesados».</p>
        <label>Carpeta
          <div className="row tight">
            <input value={s.hotFolder} readOnly />
            {d && <button type="button" onClick={() => pick('hotFolder')}>Cambiar…</button>}
            {d && <button type="button" onClick={() => d.openPath(s.hotFolder)}>Abrir</button>}
          </div>
        </label>
        {!d && <label>Ruta<input defaultValue={s.hotFolder} onBlur={e => e.target.value !== s.hotFolder && save({ hotFolder: e.target.value })} /></label>}
        <label className="check"><input type="checkbox" checked={s.hotFolderEnabled} onChange={e => save({ hotFolderEnabled: e.target.checked })} /> Vigilar la carpeta</label>
        <label className="check"><input type="checkbox" checked={s.keepOriginals} onChange={e => save({ keepOriginals: e.target.checked })} /> Guardar también los originales en «Procesados»</label>
        {s.keepOriginals && vault?.encrypted && <p className="muted small">Ojo: los originales de «Procesados» quedan <b>sin cifrar</b>. Docunex ya guarda su propia copia cifrada, así que normalmente no hacen falta.</p>}
        <p className="small">
          {h.error ? <span className="error">{h.error}</span>
            : h.running ? <>Vigilando. Última revisión: {h.lastScan ? fmtDateTime(h.lastScan) : '—'} · {h.processed} procesados desde que se abrió Docunex.</>
            : <span className="muted">Desactivada.</span>}
        </p>
        <button disabled={!!busy || !h.running} onClick={() => act('scan', async () => {
          const r = await api.send<{ processed: number }>('POST', '/api/personal/scan');
          return r.processed ? `${r.processed} archivo(s) procesados` : 'No hay archivos nuevos listos';
        })}>{busy === 'scan' ? 'Revisando…' : 'Revisar ahora'}</button>
        {h.recent.length > 0 && <table className="list compact">
          <thead><tr><th>Archivo</th><th>Resultado</th><th>Hora</th></tr></thead>
          <tbody>{h.recent.map((r, i) => (
            <tr key={i}><td>{r.name}</td><td className={r.result === 'error' ? 'error' : ''}>{RESULT[r.result]}{r.error && `: ${r.error}`}</td><td className="small">{fmtDateTime(r.at)}</td></tr>
          ))}</tbody>
        </table>}
      </div>

      <div className="card wide">
        <h4>Subcarpetas de la carpeta caliente</h4>
        <p className="muted small">Si dentro de la carpeta caliente hay una subcarpeta con el nombre de un archivador (por ejemplo «Entrada\Facturas»), lo que caiga en ella se archiva directamente ahí, sin clasificar. Muchas copiadoras dejan elegir la carpeta de destino al escanear.</p>
        <div className="row">
          <button disabled={!!busy} onClick={() => act('subfolders', async () => {
            const r = await api.send<{ created: number }>('POST', '/api/personal/hot-subfolders');
            return `Listo: ${r.created} subcarpetas en la carpeta caliente, una por archivador. Si creas archivadores nuevos, vuelve a pulsarlo.`;
          })}>Crear una subcarpeta por archivador</button>
          {d && <button onClick={() => d.openPath(s.hotFolder)}>Abrir la carpeta caliente</button>}
        </div>
      </div>

      {d?.getShare && <ShareCard d={d} />}

      <div className="card wide">
        <h4>Copias de seguridad</h4>
        <p className="muted small">Todo Docunex está en este equipo: si el disco falla, solo te quedará la copia. Elige una carpeta en un disco externo o en OneDrive. Se hace una copia al día y se guardan las 10 últimas.</p>
        <label>Carpeta de copias
          <div className="row tight">
            <input value={s.backupDir} readOnly />
            {d && <button type="button" onClick={() => pick('backupDir')}>Cambiar…</button>}
            {d && <button type="button" onClick={() => d.openPath(s.backupDir)}>Abrir</button>}
          </div>
        </label>
        {!d && <label>Ruta<input defaultValue={s.backupDir} onBlur={e => e.target.value !== s.backupDir && save({ backupDir: e.target.value })} /></label>}
        <label className="check"><input type="checkbox" checked={s.backupEnabled} onChange={e => save({ backupEnabled: e.target.checked })} /> Copia automática diaria</label>
        <p className="small">Última copia: {s.lastBackup ? fmtDateTime(s.lastBackup) : <b className="error">ninguna todavía</b>}
          {s.lastBackupError && <span className="error"> · Último fallo: {s.lastBackupError}</span>}</p>
        <button className="primary" disabled={!!busy} onClick={() => act('backup', async () => {
          const r = await api.send<{ dir: string }>('POST', '/api/personal/backup');
          return `Copia hecha en ${r.dir}`;
        })}>{busy === 'backup' ? 'Copiando…' : 'Hacer copia ahora'}</button>
        <p className="muted small">Para recuperar una copia: menú Archivo → «Restaurar una copia…».</p>
        {vault?.encrypted && <div className="vault">
          <p className="small"><b>🔒 Documentos y copias cifrados (AES-256).</b> Fuera de Docunex no se pueden abrir.</p>
          <p className="small">Código de las copias: <code>{vault.code}</code> <button type="button" className="small" onClick={() => navigator.clipboard.writeText(vault.code ?? '')}>Copiar</button></p>
          <p className="muted small">Apúntalo en un lugar seguro, fuera de este equipo. Hace falta para restaurar una copia en otro PC, o si Windows pierde la clave (por ejemplo, al restablecer el usuario). Sin él, las copias no se pueden abrir.</p>
        </div>}
      </div>

      {d && autoStart !== null && <div className="card wide">
        <h4>Arranque</h4>
        <label className="check"><input type="checkbox" checked={autoStart} onChange={async e => { await d.setAutoStart(e.target.checked); setAutoStart(e.target.checked); }} />
          Abrir Docunex al encender el equipo, para que la carpeta caliente funcione siempre</label>
        <p className="muted small">Al cerrar la ventana, Docunex sigue funcionando junto al reloj de Windows. Para cerrarlo del todo: menú Archivo → Salir.</p>
      </div>}
      <LockCard />
      {msg && <p className="notice">{msg}</p>}
    </div>
  );
}

/** Pantalla para abrir Docunex cuando tiene contraseña. */
export function Unlock({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  const [help, setHelp] = useState(false);
  const [recovered, setRecovered] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const r = await api.send<{ recovered: boolean }>('POST', '/api/unlock', { password: pw });
      if (r.recovered) setRecovered(true); else onDone();
    } catch (err) { setError((err as Error).message); setPw(''); }
  }
  if (recovered) return (
    <div className="login"><div className="card">
      <h1>Docunex</h1>
      <p className="tagline">Document Management Platform</p>
      <p>Has entrado con el código de recuperación, así que <b>se ha quitado la contraseña</b>. Puedes poner una nueva en Ajustes → Carpeta caliente y copias.</p>
      <button className="primary" onClick={onDone}>Continuar</button>
    </div></div>
  );
  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <h1>Docunex</h1>
        <p className="tagline">Document Management Platform</p>
        <label>Contraseña<input type="password" autoFocus required autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} /></label>
        {error && <p className="error">{error}</p>}
        <button className="primary">Abrir</button>
        <button type="button" className="link" onClick={() => setHelp(!help)}>¿La has olvidado?</button>
        {help && <p className="muted small">Escribe en el mismo campo el código de recuperación que se mostró al poner la contraseña (por ejemplo ABCD-EFGH-JKLM-NPQR). Con él entras y la contraseña se quita.</p>}
      </form>
    </div>
  );
}

/** Ajuste: contraseña opcional al abrir. */
function LockCard() {
  const [locked, setLocked] = useState<boolean | null>(null);
  const [f, setF] = useState({ current: '', password: '', repeat: '' });
  const [mode, setMode] = useState<'' | 'set' | 'remove'>('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const load = () => api.get<{ locked: boolean }>('/api/edition').then(r => setLocked(r.locked));
  useEffect(() => { load(); }, []);
  if (locked === null) return null;
  const reset = () => { setF({ current: '', password: '', repeat: '' }); setMode(''); setError(''); };
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (mode === 'set' && f.password !== f.repeat) { setError('Las dos contraseñas no coinciden'); return; }
    try {
      const r = await api.send<{ locked: boolean; recoveryCode?: string }>('POST', '/api/personal/lock',
        { password: mode === 'remove' ? null : f.password, current: locked ? f.current : undefined });
      setCode(r.recoveryCode ?? '');
      reset(); load();
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="card wide">
      <h4>Contraseña al abrir {locked ? <span className="badge aprobado">Activada</span> : <span className="badge">Desactivada</span>}</h4>
      <p className="muted small">Opcional. Se pide al abrir Docunex y cada vez que vuelves a abrir la ventana desde el icono junto al reloj (menú Archivo → Bloquear para pedirla ya). La carpeta caliente sigue archivando mientras tanto.
        Protege frente a otras personas que usen este equipo; los archivos del disco no se cifran, así que conviene que Windows también tenga contraseña.</p>
      {code && <div className="hint">
        <b>Apunta este código de recuperación y guárdalo en un sitio seguro:</b>
        <div className="mono" style={{ fontSize: 20, margin: '8px 0', letterSpacing: '.08em' }}>{code}</div>
        Si olvidas la contraseña, es la única forma de volver a entrar. No se volverá a mostrar.
        <div className="row"><button onClick={() => setCode('')}>Ya lo he apuntado</button></div>
      </div>}
      {!mode && <div className="row">
        <button className="primary" onClick={() => { setCode(''); setMode('set'); }}>{locked ? 'Cambiar contraseña' : 'Poner contraseña'}</button>
        {locked && <button className="danger" onClick={() => { setCode(''); setMode('remove'); }}>Quitar contraseña</button>}
      </div>}
      {mode && <form onSubmit={submit}>
        {locked && <label>Contraseña actual (o código de recuperación)<input type="password" required autoComplete="current-password" value={f.current} onChange={e => setF({ ...f, current: e.target.value })} /></label>}
        {mode === 'set' && <div className="grid2">
          <label>Nueva contraseña o PIN (mínimo 4)<input type="password" required minLength={4} autoComplete="new-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></label>
          <label>Repítela<input type="password" required minLength={4} autoComplete="new-password" value={f.repeat} onChange={e => setF({ ...f, repeat: e.target.value })} /></label>
        </div>}
        {error && <p className="error">{error}</p>}
        <div className="row"><button className={mode === 'remove' ? 'danger' : 'primary'}>{mode === 'remove' ? 'Quitar' : 'Guardar'}</button><button type="button" onClick={reset}>Cancelar</button></div>
      </form>}
    </div>
  );
}

/** Compartir la carpeta caliente en la red para que la copiadora escanee a ella. Solo en Windows. */
function ShareCard({ d }: { d: DesktopBridge }) {
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => { d.getShare?.().then(setInfo); }, [d]);
  if (!info?.supported) return null;
  async function run(action: 'on' | 'off' | 'rotate', confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true); setMsg('Windows te pedirá permiso de administrador…');
    const r = await d.setShare!(action);
    setBusy(false);
    if (r.error) setMsg(r.error);
    else { setInfo(r.info!); setMsg(action === 'off' ? 'Se ha dejado de compartir.' : 'Listo. Configura la copiadora con estos datos.'); }
  }
  const copy = (t: string) => navigator.clipboard.writeText(t);
  const Row = ({ k, v }: { k: string; v: string }) => (
    <tr><th>{k}</th><td><code>{v}</code></td><td><button type="button" className="small" onClick={() => copy(v)}>Copiar</button></td></tr>
  );
  return (
    <div className="card wide">
      <h4>Compartir con la copiadora</h4>
      <p className="muted small">Comparte la carpeta caliente en la red de la oficina para que la copiadora pueda «escanear a carpeta» (SMB). Docunex crea un usuario de Windows solo para la copiadora, «{info.user}», con una contraseña propia; solo puede dejar archivos en la carpeta caliente.</p>
      {info.enabled ? <>
        {!info.active && <p className="error small">Windows no tiene ahora la carpeta compartida. Pulsa «Volver a compartir».</p>}
        <table className="list compact"><tbody>
          <Row k="Carpeta en red" v={`\\\\${info.computer}\\${info.share}`} />
          {info.ips.map(ip => <Row key={ip} k="Por IP" v={`\\\\${ip}\\${info.share}`} />)}
          <Row k="Usuario" v={info.user} />
          {info.password ? <Row k="Contraseña" v={info.password} /> : <tr><th>Contraseña</th><td colSpan={2} className="muted">Abre Docunex para verla</td></tr>}
        </tbody></table>
        <p className="muted small">Para una subcarpeta, añade su nombre al final: {`\\\\${info.computer}\\${info.share}\\Facturas`}. Compartida desde {info.at ? fmtDateTime(info.at) : '—'}.</p>
        {info.warnings.map((w, i) => <p key={i} className="error small">{w}</p>)}
        <div className="row">
          <button disabled={busy} onClick={() => run('on')}>Volver a compartir</button>
          <button disabled={busy} onClick={() => run('rotate', 'Se pondrá una contraseña nueva y habrá que cambiarla también en la copiadora. ¿Seguir?')}>Cambiar contraseña</button>
          <button disabled={busy} onClick={() => run('off', 'La copiadora dejará de poder escanear a Docunex. ¿Seguir?')}>Dejar de compartir</button>
        </div>
      </> : (
        <button className="primary" disabled={busy} onClick={() => run('on')}>Compartir en red</button>
      )}
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}
