import { useState, type FormEvent } from 'react';
import { api } from './api';
import { SectorSelect } from './folders';

export function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [f, setF] = useState({ email: '', password: '', name: '', orgName: '', sector: 'despacho' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (mode === 'login') await api.send('POST', '/api/login', { email: f.email, password: f.password });
      else await api.send('POST', '/api/signup', f);
      onDone();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <h1>DocuOrd</h1>
        <p className="tagline">Document Management Platform</p>
        <p className="muted">Gestión documental para despachos y empresas de cualquier sector</p>
        {mode === 'signup' && <>
          <label>Nombre de la organización<input required value={f.orgName} onChange={set('orgName')} /></label>
          <label>Tipo
            <SectorSelect value={f.sector} onChange={v => setF({ ...f, sector: v })} />
          </label>
          <label>Tu nombre<input required value={f.name} onChange={set('name')} /></label>
        </>}
        <label>Correo<input type="email" required autoComplete="username" value={f.email} onChange={set('email')} /></label>
        <label>Contraseña<input type="password" required minLength={mode === 'signup' ? 10 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={f.password} onChange={set('password')} /></label>
        {error && <p className="error">{error}</p>}
        <button className="primary" disabled={busy}>{mode === 'login' ? 'Entrar' : 'Crear cuenta'}</button>
        <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>
          {mode === 'login' ? '¿Nueva organización? Crea una cuenta' : 'Ya tengo cuenta'}
        </button>
      </form>
    </div>
  );
}
