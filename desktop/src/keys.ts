// Clave de cifrado del equipo y ventana para pedir el «código de las copias».
import { app, BrowserWindow, dialog, safeStorage } from 'electron';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { recoveryCode } from '../../server/src/personal.js';
import { isSealed, newVault, normalizeCode, unwrapKey, wrapKey, type Vault, type WrappedKey } from '../../server/src/vault.js';

/** «ABCDEFGH…» → «ABCD-EFGH-…» */
export const prettyCode = (c: string) => normalizeCode(c).match(/.{1,4}/g)?.join('-') ?? '';

const esc = (s: string) => s.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

/**
 * Pide el código de las copias en una ventanita. Sin JavaScript: el formulario «navega» a
 * docunex-codigo:?c=… y aquí se intercepta. Devuelve null si se cierra la ventana.
 */
export function askCode(opts: { title: string; message: string; error?: string; parent?: BrowserWindow | null; icon?: Electron.NativeImage }): Promise<string | null> {
  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${esc(opts.title)}</title>
<style>body{font:14px/1.5 "Segoe UI",system-ui,sans-serif;margin:0;padding:22px;color:#0f172a;background:#f8fafc}
h1{font-size:17px;margin:0 0 8px}p{margin:0 0 14px;color:#475569}.err{color:#e11d48;font-weight:600}
input{width:100%;box-sizing:border-box;font:16px/1 ui-monospace,Consolas,monospace;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;letter-spacing:.06em;text-transform:uppercase}
.row{display:flex;justify-content:flex-end;margin-top:14px}button{font:600 14px "Segoe UI",sans-serif;padding:9px 18px;border:0;border-radius:8px;background:#4f46e5;color:#fff;cursor:pointer}</style>
</head><body><h1>${esc(opts.title)}</h1><p>${esc(opts.message)}</p>${opts.error ? `<p class="err">${esc(opts.error)}</p>` : ''}
<form action="docunex-codigo:" method="get"><input name="c" autofocus required autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX">
<div class="row"><button type="submit">Aceptar</button></div></form></body></html>`;
  return new Promise(resolve => {
    const parent = opts.parent && !opts.parent.isDestroyed() ? opts.parent : undefined;
    const w = new BrowserWindow({
      width: 480, height: 330, parent, modal: !!parent, resizable: false, minimizable: false, maximizable: false,
      title: opts.title, icon: opts.icon, autoHideMenuBar: true, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, javascript: false },
    });
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      resolve(v);
      if (!w.isDestroyed()) w.close();
    };
    w.webContents.on('will-navigate', (e, target) => {
      e.preventDefault();
      if (target.startsWith('docunex-codigo:')) finish(new URL(target).searchParams.get('c') ?? '');
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.once('ready-to-show', () => w.show());
    w.on('closed', () => finish(null));
    w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });
}

/**
 * Guarda y carga la clave del equipo.
 *  · clave.dat: la clave protegida por Windows (DPAPI). Es la que se usa a diario.
 *  · clave-recuperacion.json: la misma clave envuelta con el código de las copias, por si Windows
 *    pierde su protección (perfil restablecido, disco movido a otro equipo).
 */
export class KeyStore {
  private protectedFile: string;
  private recoveryFile: string;
  private plainFile: string;

  constructor(dir: string, private log: (m: string) => void, private icon?: Electron.NativeImage) {
    this.protectedFile = path.join(dir, 'clave.dat');
    this.recoveryFile = path.join(dir, 'clave-recuperacion.json');
    this.plainFile = path.join(dir, 'clave-sin-proteger.json');
  }

  save(v: Vault): void {
    const json = JSON.stringify({ k: v.key.toString('base64'), c: v.code });
    if (safeStorage.isEncryptionAvailable()) writeFileSync(this.protectedFile, safeStorage.encryptString(json));
    // Solo fuera de Windows y sin almacén de claves del sistema (pruebas): sin proteger.
    else writeFileSync(this.plainFile, json);
    writeFileSync(this.recoveryFile, JSON.stringify(wrapKey(v)));
  }

  private read(file: string, decode: (b: Buffer) => string): Vault | null {
    if (!existsSync(file)) return null;
    try {
      const j = JSON.parse(decode(readFileSync(file))) as { k: string; c: string };
      return { key: Buffer.from(j.k, 'base64'), code: j.c };
    } catch (e) {
      this.log(`No se pudo leer ${path.basename(file)}: ${(e as Error).message}`);
      return null;
    }
  }

  async load(filesDir: string): Promise<Vault> {
    const v = (safeStorage.isEncryptionAvailable() && this.read(this.protectedFile, b => safeStorage.decryptString(b)))
      || this.read(this.plainFile, b => b.toString('utf8'));
    if (v) return v;

    if (existsSync(this.recoveryFile)) {
      // Windows ya no puede abrir la clave: se recupera con el código de las copias.
      const w = JSON.parse(readFileSync(this.recoveryFile, 'utf8')) as WrappedKey;
      let error: string | undefined;
      for (;;) {
        const code = await askCode({
          title: 'Docunex: código de las copias',
          message: 'Windows no ha podido abrir la clave de tus documentos (pasa si se restablece el usuario de Windows o se cambia de equipo). Escribe el código de las copias que apuntaste al instalar Docunex.',
          error, icon: this.icon,
        });
        if (code === null) {
          dialog.showErrorBox('Docunex', 'Sin el código de las copias no se pueden abrir los documentos. Vuelve a abrir Docunex cuando lo tengas.');
          app.exit(1);
          throw new Error('Sin código');
        }
        try {
          const found = { key: unwrapKey(w, code), code: prettyCode(code) };
          this.save(found);
          this.log('Clave recuperada con el código de las copias');
          return found;
        } catch {
          error = 'Código incorrecto. Revisa que esté bien copiado.';
        }
      }
    }

    if (hasSealedFiles(filesDir)) {
      // Hay documentos cifrados pero ni rastro de su clave: solo una copia de seguridad los recupera.
      dialog.showErrorBox('Docunex', 'No se encuentra la clave de los documentos de este equipo. Para recuperarlos, usa el menú Archivo → «Restaurar una copia…» con tu última copia de seguridad y su código.');
      this.log('Documentos cifrados sin clave');
    }
    const created = newVault(recoveryCode());
    this.save(created);
    this.log('Creada la clave de cifrado del equipo');
    return created;
  }
}

function hasSealedFiles(dir: string): boolean {
  try {
    for (const org of readdirSync(dir)) {
      for (const name of readdirSync(path.join(dir, org)).slice(0, 5)) {
        const buf = readFileSync(path.join(dir, org, name));
        if (isSealed(buf)) return true;
      }
    }
  } catch { /* sin documentos */ }
  return false;
}
