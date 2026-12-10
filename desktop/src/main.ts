// DocuOrd, edición personal para Windows: el servidor y la base de datos van dentro del programa.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session, shell, Tray, type MenuItemConstructorOptions } from 'electron';
import { appendFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../server/src/app.js';
import { refreshFields } from '../../server/src/refresh.js';
import { COOKIE } from '../../server/src/auth.js';
import { runMigrations } from '../../server/src/migrate.js';
import { createTesseract, type OcrEngine } from '../../server/src/ocr.js';
import { isBackup, keyForBackup, Personal, personalSessionToken, restoreBackup } from '../../server/src/personal.js';
import { sealExisting, type Vault } from '../../server/src/vault.js';
import { askCode, KeyStore, prettyCode } from './keys.js';
import { createPglite, type PgliteDb } from '../../server/src/pglite.js';
import { computerName, lanIps, runElevated, scannerPassword, SHARE_NAMES, shareExists, shareNames, ShareStore, type ShareInfo } from './share.js';
import { SealedDiskStorage } from '../../server/src/storage.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const resources = path.join(here, '..');
const startHidden = process.argv.includes('--oculto');

// Antes el programa se llamaba Docunex: si ese equipo ya tiene datos con el nombre antiguo, se siguen usando ahí
// (la clave de los documentos, la base de datos y la carpeta que comparte la copiadora no se mueven).
const legacyData = path.join(app.getPath('appData'), 'Docunex');
if (!existsSync(path.join(app.getPath('userData'), 'datos')) && existsSync(path.join(legacyData, 'datos'))) app.setPath('userData', legacyData);
const userData = app.getPath('userData');
const docsDir = ['DocuOrd', 'Docunex'].map(n => path.join(app.getPath('documents'), n))
  .find(d => existsSync(d)) ?? path.join(app.getPath('documents'), 'DocuOrd');
const paths = {
  data: path.join(userData, 'datos'),
  files: path.join(userData, 'archivos'),
  log: path.join(userData, existsSync(path.join(userData, 'docunex.log')) ? 'docunex.log' : 'docuord.log'),
  hotFolder: path.join(docsDir, 'Entrada'),
  backups: path.join(docsDir, 'Copias'),
  share: path.join(userData, 'compartir.json'),
};

function log(msg: string): void {
  try { appendFileSync(paths.log, `${new Date().toISOString()} ${msg}\n`); } catch { /* sin registro */ }
}

let server: FastifyInstance | null = null;
let db: PgliteDb | null = null;
let ocr: OcrEngine | null = null;
let personal: Personal | null = null;
let vault: Vault | undefined;
let url = '';
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let trayHintShown = false;

const icon = () => nativeImage.createFromPath(path.join(resources, 'build', 'icon.png'));

async function startServer(): Promise<void> {
  mkdirSync(userData, { recursive: true });
  mkdirSync(paths.hotFolder, { recursive: true });
  db = await createPglite(paths.data);
  await runMigrations(db, path.join(resources, 'migrations'));
  // Los documentos se guardan cifrados con la clave del equipo.
  vault = await new KeyStore(userData, log, icon()).load(paths.files);
  const storage = new SealedDiskStorage(paths.files, vault.key);
  ocr = createTesseract();
  const ingest = { db, storage, ai: null, ocr, aiMaxChars: 0 };
  const pdb = db;
  personal = new Personal(db, ingest, { dumpDb: () => pdb.dump(), filesDir: paths.files, defaults: { hotFolder: paths.hotFolder, backupDir: paths.backups }, log, vault });
  server = await buildApp({
    db, storage, ai: null, ocr, personal,
    cookieSecure: false, sessionDays: 3650, maxUploadBytes: 200 * 1024 * 1024, aiMaxChars: 0, signupOpen: false,
    webDir: path.join(resources, 'web'),
  });
  await server.listen({ port: 0, host: '127.0.0.1' });
  const addr = server.server.address();
  url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  await personal.start();

  // El puerto cambia en cada arranque, así que la sesión se crea de nuevo. Con contraseña, se pide en la ventana.
  await db.query('DELETE FROM sessions');
  if (!(await personal.lock())) {
    const token = await personalSessionToken(db, 3650);
    if (token) {
      await session.defaultSession.cookies.set({ url, name: COOKIE, value: token, httpOnly: true, sameSite: 'lax', expirationDate: Date.now() / 1000 + 3650 * 86400 });
    }
  }
  log(`Servidor en ${url}`);
  // Relee los importes de los documentos que se guardaron con una versión anterior (en segundo plano).
  refreshFields(db).then(n => n && log(`campos releídos: ${n}`), e => log(`releer campos: ${(e as Error).message}`));
  // Documentos de antes de activar el cifrado: se cifran en segundo plano, una sola vez.
  const key = vault.key;
  sealExisting(paths.files, key).then(n => { if (n) log(`Cifrados ${n} documentos que estaban sin cifrar`); })
    .catch(e => log(`Cifrando documentos antiguos: ${(e as Error).message}`));
}

/** Con contraseña activada: cierra la sesión para que se vuelva a pedir. La carpeta caliente sigue funcionando. */
async function relock(): Promise<boolean> {
  if (!db || !personal || !(await personal.lock())) return false;
  await db.query('DELETE FROM sessions');
  await session.defaultSession.cookies.remove(url, COOKIE);
  await win?.loadURL(url);
  return true;
}

async function stopServer(): Promise<void> {
  personal?.stop();
  await server?.close().catch(() => undefined);
  await ocr?.close().catch(() => undefined);
  await db?.end().catch(() => undefined);
  server = null; db = null; ocr = null; personal = null;
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 900, minHeight: 600, title: 'DocuOrd', icon: icon(), show: false,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, plugins: true },
  });
  win.once('ready-to-show', () => { if (!startHidden) win?.show(); });
  // Los enlaces externos se abren en el navegador; la ventana solo muestra DocuOrd.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target) && !target.startsWith(url)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => { if (!target.startsWith(url)) e.preventDefault(); });
  win.on('close', e => {
    if (quitting) return;
    // Cerrar la ventana no cierra DocuOrd: la carpeta caliente sigue funcionando.
    e.preventDefault();
    win?.hide();
    relock().catch(err => log(`No se ha podido bloquear: ${(err as Error).message}`));
    if (!trayHintShown && tray) {
      trayHintShown = true;
      tray.displayBalloon({ title: 'DocuOrd sigue funcionando', content: 'La carpeta caliente sigue activa. Para cerrarlo del todo: clic derecho en este icono → Salir.', iconType: 'info' });
    }
  });
  win.loadURL(url);
}

function show(): void {
  if (!win) createWindow();
  win?.show();
  win?.focus();
}

async function openHotFolder(): Promise<void> {
  const s = await personal?.settings();
  const dir = s?.hotFolder ?? paths.hotFolder;
  mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
}

async function backupNow(): Promise<void> {
  try {
    const dir = await personal!.backup();
    dialog.showMessageBox({ type: 'info', title: 'DocuOrd', message: 'Copia de seguridad hecha', detail: dir });
  } catch (e) {
    dialog.showErrorBox('No se ha podido hacer la copia', (e as Error).message);
  }
}

async function restore(): Promise<void> {
  const r = await dialog.showOpenDialog({ title: 'Elige la carpeta de la copia (DocuOrd-copia-… o Docunex-copia-…)', properties: ['openDirectory'], defaultPath: (await personal?.settings())?.backupDir });
  const dir = r.filePaths[0];
  if (!dir) return;
  if (!(await isBackup(dir))) { dialog.showErrorBox('DocuOrd', 'Esa carpeta no es una copia de DocuOrd. Elige una carpeta «DocuOrd-copia-…».'); return; }
  const ok = await dialog.showMessageBox({
    type: 'warning', buttons: ['Restaurar', 'Cancelar'], defaultId: 1, cancelId: 1, title: 'Restaurar una copia',
    message: '¿Sustituir los documentos actuales por los de la copia?',
    detail: `Copia: ${path.basename(dir)}\n\nLo actual no se borra: se aparta en la carpeta de datos de DocuOrd por si lo necesitas. DocuOrd se reiniciará.`,
  });
  if (ok.response !== 0) return;
  // Copia cifrada de otro equipo (u otra clave): hace falta su código.
  let target: Vault | null = null;
  try {
    let need = await keyForBackup(dir, vault);
    let error: string | undefined;
    while (need.needsCode) {
      const code = await askCode({ title: 'Código de las copias', message: 'Esta copia está cifrada con la clave de otro equipo. Escribe su código de las copias (está en Ajustes → Carpeta caliente y copias de ese equipo, o en la hoja de entrega).', error, parent: win, icon: icon() });
      if (code === null) return;
      try { need = await keyForBackup(dir, vault, code); } catch (e) { error = (e as Error).message; }
    }
    target = need.vault;
  } catch (e) {
    dialog.showErrorBox('No se ha podido leer la copia', (e as Error).message);
    return;
  }
  try {
    await stopServer();
    await restoreBackup(dir, paths.data, paths.files, target);
    // La clave de la copia pasa a ser la de este equipo.
    if (target && vault && target.key !== vault.key) {
      // La clave anterior se aparta junto a los documentos anteriores, que siguen cifrados con ella.
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      for (const f of ['clave.dat', 'clave-recuperacion.json', 'clave-sin-proteger.json']) {
        const from = path.join(userData, f);
        if (existsSync(from)) copyFileSync(from, path.join(userData, `${f}-antes-de-restaurar-${stamp}`));
      }
      new KeyStore(userData, log).save({ key: target.key, code: prettyCode(target.code) });
    }
    log(`Restaurada la copia ${dir}`);
  } catch (e) {
    dialog.showErrorBox('No se ha podido restaurar', (e as Error).message);
  }
  quitting = true;
  app.relaunch();
  app.exit(0);
}

function quit(): void {
  quitting = true;
  app.quit();
}

function buildMenus(): void {
  const template: MenuItemConstructorOptions[] = [
    { label: 'Archivo', submenu: [
      { label: 'Abrir la carpeta caliente', click: () => openHotFolder() },
      { type: 'separator' },
      { label: 'Hacer una copia de seguridad ahora', click: () => backupNow() },
      { label: 'Restaurar una copia…', click: () => restore() },
      { type: 'separator' },
      { label: 'Bloquear (pide la contraseña)', accelerator: 'Ctrl+L', click: () => {
        relock().then(done => { if (!done) dialog.showMessageBox({ type: 'info', title: 'DocuOrd', message: 'No hay contraseña puesta', detail: 'Puedes ponerla en Ajustes → Carpeta caliente y copias → Contraseña al abrir.' }); });
      } },
      { label: 'Salir de DocuOrd', accelerator: 'Ctrl+Q', click: quit },
    ] },
    { label: 'Ver', submenu: [
      { label: 'Recargar', role: 'reload' },
      { label: 'Aumentar', role: 'zoomIn' }, { label: 'Reducir', role: 'zoomOut' }, { label: 'Tamaño normal', role: 'resetZoom' },
      { type: 'separator' }, { label: 'Pantalla completa', role: 'togglefullscreen' },
    ] },
    { label: 'Ayuda', submenu: [
      { label: 'Abrir la carpeta de datos de DocuOrd', click: () => shell.openPath(userData) },
      { label: `Acerca de DocuOrd ${app.getVersion()}`, click: () => dialog.showMessageBox({ type: 'info', title: 'DocuOrd', message: `DocuOrd ${app.getVersion()}`, detail: 'Edición personal. Tus documentos se guardan solo en este equipo.' }) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  tray = new Tray(icon().resize({ width: 16, height: 16 }));
  tray.setToolTip('DocuOrd');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir DocuOrd', click: show },
    { label: 'Abrir la carpeta caliente', click: () => openHotFolder() },
    { type: 'separator' },
    { label: 'Salir', click: quit },
  ]));
  tray.on('click', show);
}

function registerIpc(): void {
  const fromUs = (e: Electron.IpcMainInvokeEvent) => e.senderFrame?.url.startsWith(url) ?? false;
  ipcMain.handle('docuord:pickFolder', async (e, current?: string) => {
    if (!fromUs(e)) return null;
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], defaultPath: typeof current === 'string' ? current : undefined });
    return r.filePaths[0] ?? null;
  });
  ipcMain.handle('docuord:openPath', async (e, p: string) => {
    if (!fromUs(e) || typeof p !== 'string') return;
    mkdirSync(p, { recursive: true });
    await shell.openPath(p);
  });
  // Compartir la carpeta caliente en red. La contraseña solo se enseña con la sesión abierta (no en la pantalla de bloqueo).
  const store = new ShareStore(paths.share);
  const signedIn = async (): Promise<boolean> => {
    const c = await session.defaultSession.cookies.get({ url, name: COOKIE });
    if (!c.length) return false;
    const r = await fetch(`${url}/api/me`, { headers: { cookie: `${COOKIE}=${c[0].value}` } }).catch(() => null);
    return !!r?.ok;
  };
  const shareInfo = async (): Promise<ShareInfo> => {
    const st = store.read();
    // Compartida antes con el nombre de Docunex: se sigue enseñando ese, que es el que tiene la copiadora.
    const names = st?.enabled ? shareNames(st) : SHARE_NAMES;
    const ok = await signedIn();
    return {
      supported: process.platform === 'win32',
      enabled: !!st?.enabled, active: await shareExists(names.share),
      computer: computerName(), ips: lanIps(), share: names.share, user: `${computerName()}\\${names.user}`,
      password: ok && st?.enabled ? st.password : null,
      folder: st?.folder ?? null, at: st?.at ?? null, warnings: st?.warnings ?? [],
    };
  };
  ipcMain.handle('docuord:getShare', async e => (fromUs(e) ? shareInfo() : null));
  ipcMain.handle('docuord:setShare', async (e, action: unknown) => {
    if (!fromUs(e) || !personal || process.platform !== 'win32') return { error: 'No disponible' };
    if (action !== 'on' && action !== 'off' && action !== 'rotate') return { error: 'Acción no válida' };
    if (!(await signedIn())) return { error: 'Abre DocuOrd primero' };
    const prev = store.read();
    const folder = (await personal.settings()).hotFolder;
    mkdirSync(folder, { recursive: true });
    const password = action === 'on' && prev?.enabled && prev.password ? prev.password : scannerPassword();
    // Si ya estaba compartida, se mantienen sus nombres para no desconfigurar la copiadora.
    const names = prev?.enabled || action === 'off' ? shareNames(prev) : SHARE_NAMES;
    const r = await runElevated(action === 'off' ? 'off' : 'on', action === 'off' ? (prev?.folder ?? folder) : folder, password, names);
    if (!r) return { error: 'Cancelado: Windows no dio permiso de administrador.' };
    log(`compartir ${action}: ${r.ok ? 'ok' : r.error}`);
    if (!r.ok) return { error: r.error ?? 'No se pudo completar' };
    store.write(action === 'off'
      ? { enabled: false, folder: prev?.folder ?? folder, password: '', at: new Date().toISOString(), warnings: [], ...names }
      : { enabled: true, folder, password, at: new Date().toISOString(), warnings: r.warnings, ...names });
    return { info: await shareInfo() };
  });
  ipcMain.handle('docuord:getAutoStart', e => fromUs(e) && app.getLoginItemSettings().openAtLogin);
  ipcMain.handle('docuord:setAutoStart', (e, on: boolean) => {
    if (fromUs(e)) app.setLoginItemSettings({ openAtLogin: !!on, args: ['--oculto'] });
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('es.docuord.personal');
  app.on('second-instance', show);
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', e => {
    if (!server) return;
    e.preventDefault();
    stopServer().finally(() => app.exit(0));
  });
  app.on('window-all-closed', () => { /* sigue en la bandeja */ });
  app.whenReady().then(async () => {
    try {
      await startServer();
    } catch (e) {
      log(`Error al arrancar: ${(e as Error).stack}`);
      dialog.showErrorBox('DocuOrd no ha podido arrancar', `${(e as Error).message}\n\nRegistro: ${paths.log}`);
      app.exit(1);
      return;
    }
    registerIpc();
    buildMenus();
    createWindow();
  });
}
