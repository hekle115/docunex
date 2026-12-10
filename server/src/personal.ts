import { randomBytes } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { SECTOR_IDS } from './sectors.js';
import { checkLoginRate, clearLoginFailures, createSession, hashPassword, recordLoginFailure, requireRole, requireUser, setSessionCookie, verifyPassword } from './auth.js';
import type { Db } from './db.js';
import { tx } from './db.js';
import { HttpError } from './errors.js';
import { HotFolder } from './hotfolder.js';
import { ingestFile, type IngestDeps } from './ingest.js';
import { createOrg } from './orgs.js';
import { createPglite } from './pglite.js';
import { keyId, seal, unseal, unwrapKey, wrapKey, type Vault, type WrappedKey } from './vault.js';

/**
 * Edición personal (escritorio): un solo usuario, sin contraseña (el equipo ya es suyo),
 * carpeta caliente y copias de seguridad a otra carpeta.
 */
export interface PersonalDeps {
  dumpDb: () => Promise<Blob>;
  filesDir: string;
  defaults: { hotFolder: string; backupDir: string };
  log?: (msg: string) => void;
  /** Clave con la que se cifran documentos y copias. Sin ella, todo va sin cifrar. */
  vault?: Vault;
}

interface Settings {
  hotFolder: string;
  hotFolderEnabled: boolean;
  backupDir: string;
  backupEnabled: boolean;
  lastBackup: string | null;
  lastBackupError: string | null;
  /** Dejar también el original en «Procesados». Con cifrado, por defecto no: quedaría sin cifrar. */
  keepOriginals: boolean;
}

const KEEP_BACKUPS = 10;

interface Lock { hash: string; recovery: string }

/** Código de recuperación: 16 caracteres fáciles de copiar a mano (sin 0/O ni 1/I). */
export function recoveryCode(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(16);
  const raw = Array.from(b, x => abc[x % abc.length]).join('');
  return raw.match(/.{4}/g)!.join('-');
}
/** Nombre de archivador válido como nombre de carpeta en Windows. */
export function folderName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/[. ]+$/, '').trim() || 'Carpeta';
}
const normRecovery = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export class Personal {
  readonly hot: HotFolder;
  private backupTimer: NodeJS.Timeout | null = null;

  constructor(private db: Db, private ingest: IngestDeps, private deps: PersonalDeps) {
    this.hot = new HotFolder((name, data, folders) => this.ingestHot(name, data, folders), {
      log: deps.log, keepOriginals: async () => (await this.settings()).keepOriginals,
    });
  }

  async owner(): Promise<{ orgId: string; userId: string } | null> {
    const r = await this.db.query("SELECT org_id, id FROM users WHERE role = 'admin' AND active ORDER BY created_at LIMIT 1");
    return r.rows[0] ? { orgId: r.rows[0].org_id, userId: r.rows[0].id } : null;
  }

  private async ingestHot(name: string, data: Buffer, folders: string[] = []) {
    const o = await this.owner();
    if (!o) throw new Error('DocuOrd aún no está configurado');
    const cabinetId = folders.length ? await this.cabinetForFolders(o.orgId, folders) : null;
    return ingestFile(this.ingest, { orgId: o.orgId, userId: o.userId, filename: name, mime: '', data, source: 'carpeta', cabinetId });
  }

  /**
   * «Entrada\Fiscal\IVA» → el archivador «IVA» dentro de «Fiscal». Si la ruta no encaja entera, vale el nombre
   * de la última subcarpeta cuando solo hay un archivador con ese nombre. Si no, se clasifica como siempre.
   */
  async cabinetForFolders(orgId: string, folders: string[]): Promise<string | null> {
    const rows = (await this.db.query('SELECT id, name, parent_id FROM cabinets WHERE org_id = $1', [orgId])).rows as Array<{ id: string; name: string; parent_id: string | null }>;
    const key = (s: string) => folderName(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    let parent: string | null = null;
    let found: string | null = null;
    for (const f of folders) {
      const hit = rows.find(r => r.parent_id === parent && key(r.name) === key(f));
      if (!hit) { found = null; break; }
      found = hit.id; parent = hit.id;
    }
    if (found) return found;
    const last = rows.filter(r => key(r.name) === key(folders[folders.length - 1]));
    return last.length === 1 ? last[0].id : null;
  }

  /** Crea en la carpeta caliente una subcarpeta por archivador (con la misma estructura). */
  async createHotSubfolders(): Promise<number> {
    const o = await this.owner();
    if (!o) return 0;
    const { hotFolder } = await this.settings();
    const rows = (await this.db.query('SELECT id, name, parent_id FROM cabinets WHERE org_id = $1 ORDER BY position, name', [o.orgId])).rows as Array<{ id: string; name: string; parent_id: string | null }>;
    let n = 0;
    const make = async (parent: string | null, base: string, depth: number) => {
      if (depth >= 4) return;
      for (const r of rows.filter(x => x.parent_id === parent)) {
        const dir = path.join(base, folderName(r.name));
        await mkdir(dir, { recursive: true });
        n++;
        await make(r.id, dir, depth + 1);
      }
    };
    await make(null, hotFolder, 0);
    return n;
  }

  async settings(): Promise<Settings> {
    const r = await this.db.query('SELECT key, value FROM settings');
    const s = Object.fromEntries(r.rows.map(x => [x.key, x.value]));
    return {
      hotFolder: s.hotFolder ?? this.deps.defaults.hotFolder,
      hotFolderEnabled: s.hotFolderEnabled ?? true,
      backupDir: s.backupDir ?? this.deps.defaults.backupDir,
      backupEnabled: s.backupEnabled ?? true,
      lastBackup: s.lastBackup ?? null,
      lastBackupError: s.lastBackupError ?? null,
      keepOriginals: s.keepOriginals ?? !this.deps.vault,
    };
  }

  /** Contraseña opcional al abrir (guardada aparte: nunca sale en los ajustes). */
  async lock(): Promise<Lock | null> {
    const r = await this.db.query("SELECT value FROM settings WHERE key = 'lock'");
    const v = r.rows[0]?.value;
    return v && typeof v.hash === 'string' ? v as Lock : null;
  }

  async setLock(lock: Lock | null): Promise<void> {
    if (lock) {
      await this.db.query(
        "INSERT INTO settings (key, value) VALUES ('lock', $1::text::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
        [JSON.stringify(lock)]);
    } else {
      await this.db.query("DELETE FROM settings WHERE key = 'lock'");
    }
  }

  /** ¿Vale como contraseña o como código de recuperación? */
  async checkLock(secret: string): Promise<'password' | 'recovery' | null> {
    const l = await this.lock();
    if (!l) return null;
    if (await verifyPassword(secret, l.hash)) return 'password';
    if (await verifyPassword(normRecovery(secret), l.recovery)) return 'recovery';
    return null;
  }

  async save(patch: Partial<Settings>): Promise<void> {
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      await this.db.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
        [k, JSON.stringify(v)]);
    }
  }

  /** Arranca la carpeta caliente y las copias automáticas según los ajustes. */
  async start(): Promise<void> {
    if (!(await this.owner())) return;
    const s = await this.settings();
    if (s.hotFolderEnabled) this.hot.start(s.hotFolder); else this.hot.stop();
    if (!this.backupTimer) {
      const check = () => this.autoBackup().catch(e => this.deps.log?.(`Copia automática: ${(e as Error).message}`));
      this.backupTimer = setInterval(check, 60 * 60 * 1000);
      setTimeout(check, 60 * 1000);
    }
  }

  stop(): void {
    this.hot.stop();
    if (this.backupTimer) clearInterval(this.backupTimer);
    this.backupTimer = null;
  }

  /** Una copia al día como mucho. */
  async autoBackup(): Promise<void> {
    const s = await this.settings();
    if (!s.backupEnabled || !(await this.owner())) return;
    if (s.lastBackup && Date.now() - Date.parse(s.lastBackup) < 24 * 3600 * 1000) return;
    await this.backup();
  }

  vaultInfo(): { encrypted: boolean; code: string | null } {
    return { encrypted: !!this.deps.vault, code: this.deps.vault?.code ?? null };
  }

  /** Copia completa: base de datos y archivos, en una carpeta con fecha. Conserva las 10 últimas. */
  async backup(): Promise<string> {
    const s = await this.settings();
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dir = path.join(s.backupDir, `DocuOrd-copia-${stamp}`);
    try {
      await mkdir(dir, { recursive: true });
      const dump = Buffer.from(await (await this.deps.dumpDb()).arrayBuffer());
      const v = this.deps.vault;
      if (v) {
        // Base de datos y documentos van cifrados; la clave, protegida con el código de las copias.
        await writeFile(path.join(dir, BACKUP_DB_SEALED), seal(v.key, dump, 'basedatos'));
        await writeFile(path.join(dir, BACKUP_KEY), JSON.stringify(wrapKey(v)));
      } else {
        await writeFile(path.join(dir, BACKUP_DB), dump);
      }
      await cp(this.deps.filesDir, path.join(dir, 'archivos'), { recursive: true, force: true }).catch(e => {
        if ((e as { code?: string }).code !== 'ENOENT') throw e;
      });
      await writeFile(path.join(dir, 'LEEME.txt'),
        'Copia de seguridad de DocuOrd.\r\nPara recuperarla: abre DocuOrd, menú Archivo → «Restaurar una copia…» y elige esta carpeta.\r\n' +
        'Contiene todos tus documentos: guárdala en un lugar seguro (disco externo, OneDrive).\r\n' +
        (v ? 'Está cifrada: para restaurarla en otro equipo hace falta el «código de las copias» (Ajustes → Carpeta caliente y copias).\r\n' : ''));
      const old = (await readdir(s.backupDir)).filter(n => /^Doc(uOrd|unex)-copia-/.test(n))
        .sort((a, b) => a.slice(a.indexOf('-copia-')).localeCompare(b.slice(b.indexOf('-copia-')))).reverse().slice(KEEP_BACKUPS); // también las de cuando se llamaba Docunex
      for (const n of old) await rm(path.join(s.backupDir, n), { recursive: true, force: true });
      await this.save({ lastBackup: new Date().toISOString(), lastBackupError: null });
      return dir;
    } catch (e) {
      await this.save({ lastBackupError: `${new Date().toISOString()} · ${(e as Error).message}` });
      throw e;
    }
  }
}

/** Sesión del único usuario, para que la ventana de escritorio entre sin contraseña. */
export async function personalSessionToken(db: Db, days: number): Promise<string | null> {
  const r = await db.query("SELECT id FROM users WHERE role = 'admin' AND active ORDER BY created_at LIMIT 1");
  return r.rows[0] ? createSession(db, r.rows[0].id, days) : null;
}

const BACKUP_DB = 'basedatos.tar.gz';
const BACKUP_DB_SEALED = 'basedatos.cifrado';
const BACKUP_KEY = 'clave.json';

const exists = (f: string) => stat(f).then(x => x.isFile(), () => false);

/** Comprueba que una carpeta es una copia de DocuOrd válida. */
export async function isBackup(dir: string): Promise<boolean> {
  return (await exists(path.join(dir, BACKUP_DB))) || (await exists(path.join(dir, BACKUP_DB_SEALED)));
}

/** Si la copia está cifrada, la huella de su clave (para no pedir el código si es la misma de este equipo). */
export async function backupKey(dir: string): Promise<WrappedKey | null> {
  if (!(await exists(path.join(dir, BACKUP_DB_SEALED)))) return null;
  return JSON.parse(await readFile(path.join(dir, BACKUP_KEY), 'utf8')) as WrappedKey;
}

/**
 * Qué clave hace falta para restaurar una copia: ninguna (sin cifrar), la de este equipo,
 * o la de la copia, que se recupera con su código.
 */
export async function keyForBackup(dir: string, current: Vault | undefined, code?: string): Promise<{ vault: Vault | null; needsCode: boolean }> {
  const w = await backupKey(dir);
  if (!w) return { vault: null, needsCode: false };
  if (current && w.id === keyId(current.key)) return { vault: current, needsCode: false };
  if (!code) return { vault: null, needsCode: true };
  return { vault: { key: unwrapKey(w, code), code }, needsCode: false };
}

/**
 * Restaura una copia. Se llama con DocuOrd parado. Lo actual no se borra: se aparta con la fecha.
 * Una copia cifrada necesita su clave (ver keyForBackup); tras restaurarla, esa pasa a ser la del equipo.
 */
export async function restoreBackup(backupDir: string, dataDir: string, filesDir: string, vault?: Vault | null): Promise<void> {
  if (!(await isBackup(backupDir))) throw new Error('Esa carpeta no es una copia de DocuOrd');
  const sealed = await exists(path.join(backupDir, BACKUP_DB_SEALED));
  if (sealed && !vault) throw new Error('Esta copia está cifrada: hace falta el código de las copias');
  // Se descifra antes de tocar nada: si la clave no vale, lo actual queda intacto.
  const dump = sealed ? unseal(vault!.key, await readFile(path.join(backupDir, BACKUP_DB_SEALED)), 'basedatos')
    : await readFile(path.join(backupDir, BACKUP_DB));
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  for (const d of [dataDir, filesDir]) await rename(d, `${d}-antes-de-restaurar-${stamp}`).catch(() => undefined);
  await mkdir(path.dirname(dataDir), { recursive: true });
  const db = await createPglite(dataDir, new Blob([new Uint8Array(dump)]));
  await db.end();
  await mkdir(filesDir, { recursive: true });
  await cp(path.join(backupDir, 'archivos'), filesDir, { recursive: true }).catch(e => {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  });
}

const Setup = z.object({
  orgName: z.string().trim().min(2).max(120),
  sector: z.enum(SECTOR_IDS),
  name: z.string().trim().min(2).max(120),
});
const LockBody = z.object({
  password: z.string().min(4, 'Mínimo 4 caracteres').max(200).nullable(),
  current: z.string().max(200).optional(),
});
const SettingsPatch = z.object({
  hotFolder: z.string().trim().min(1).max(500).optional(),
  hotFolderEnabled: z.boolean().optional(),
  backupDir: z.string().trim().min(1).max(500).optional(),
  backupEnabled: z.boolean().optional(),
  keepOriginals: z.boolean().optional(),
});

export const personalRoutes = (db: Db, p: Personal, cookie: { secure: boolean; days: number }): FastifyPluginAsync => async (app) => {
  app.get('/edition', async () => ({ edition: 'personal', needsSetup: !(await p.owner()), locked: !!(await p.lock()) }));

  // Abrir con la contraseña (o con el código de recuperación, que además la quita).
  app.post('/unlock', async (req, reply) => {
    const { password } = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
    checkLoginRate('unlock');
    const how = await p.checkLock(password);
    const o = await p.owner();
    if (!how || !o) {
      recordLoginFailure('unlock');
      throw new HttpError(401, 'Contraseña incorrecta');
    }
    clearLoginFailures('unlock');
    if (how === 'recovery') await p.setLock(null);
    setSessionCookie(reply, await createSession(db, o.userId, cookie.days), cookie.secure, cookie.days);
    return { ok: true, recovered: how === 'recovery' };
  });

  // Poner, cambiar o quitar la contraseña. Si ya hay una, hay que dar la actual.
  app.post('/personal/lock', async (req) => {
    requireRole(req, 'admin');
    const b = LockBody.parse(req.body);
    if (await p.lock()) {
      checkLoginRate('unlock');
      if (!b.current || !(await p.checkLock(b.current))) {
        recordLoginFailure('unlock');
        throw new HttpError(403, 'La contraseña actual no es correcta');
      }
    }
    if (b.password === null) {
      await p.setLock(null);
      return { locked: false };
    }
    const code = recoveryCode();
    await p.setLock({ hash: await hashPassword(b.password), recovery: await hashPassword(normRecovery(code)) });
    return { locked: true, recoveryCode: code };
  });

  app.post('/setup', async (req, reply) => {
    if (await p.owner()) throw new HttpError(409, 'DocuOrd ya está configurado');
    const b = Setup.parse(req.body);
    // Sin contraseña de uso: se genera una aleatoria que nadie conoce.
    const hash = await hashPassword(randomBytes(24).toString('base64url'));
    const userId = await tx(db, c => createOrg(c, { orgName: b.orgName, sector: b.sector, name: b.name, email: 'local@docuord.local', passwordHash: hash, ip: req.ip }));
    setSessionCookie(reply, await createSession(db, userId, cookie.days), cookie.secure, cookie.days);
    await p.start();
    return reply.code(201).send({ ok: true });
  });

  app.get('/personal', async (req) => {
    requireUser(req);
    return { settings: await p.settings(), hot: p.hot.status };
  });

  app.patch('/personal', async (req) => {
    requireRole(req, 'admin');
    await p.save(SettingsPatch.parse(req.body));
    await p.start();
    return { settings: await p.settings(), hot: p.hot.status };
  });

  app.post('/personal/scan', async (req) => {
    requireRole(req, 'editor');
    return { processed: await p.hot.scan(), hot: p.hot.status };
  });

  app.post('/personal/hot-subfolders', async (req) => {
    requireRole(req, 'admin');
    return { created: await p.createHotSubfolders() };
  });

  // Estado del cifrado y código de las copias (solo con la sesión abierta).
  app.get('/personal/vault', async (req) => {
    requireRole(req, 'admin');
    return p.vaultInfo();
  });

  app.post('/personal/backup', async (req) => {
    requireRole(req, 'admin');
    try {
      return { dir: await p.backup() };
    } catch (e) {
      throw new HttpError(500, `No se ha podido hacer la copia: ${(e as Error).message}`);
    }
  });
};
