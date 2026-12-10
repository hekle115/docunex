import { randomBytes } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { createSession, hashPassword, requireRole, requireUser, setSessionCookie } from './auth.js';
import type { Db } from './db.js';
import { tx } from './db.js';
import { HttpError } from './errors.js';
import { HotFolder } from './hotfolder.js';
import { ingestFile, type IngestDeps } from './ingest.js';
import { createOrg } from './orgs.js';
import { createPglite } from './pglite.js';

/**
 * Edición personal (escritorio): un solo usuario, sin contraseña (el equipo ya es suyo),
 * carpeta caliente y copias de seguridad a otra carpeta.
 */
export interface PersonalDeps {
  dumpDb: () => Promise<Blob>;
  filesDir: string;
  defaults: { hotFolder: string; backupDir: string };
  log?: (msg: string) => void;
}

interface Settings {
  hotFolder: string;
  hotFolderEnabled: boolean;
  backupDir: string;
  backupEnabled: boolean;
  lastBackup: string | null;
  lastBackupError: string | null;
}

const KEEP_BACKUPS = 10;

export class Personal {
  readonly hot: HotFolder;
  private backupTimer: NodeJS.Timeout | null = null;

  constructor(private db: Db, private ingest: IngestDeps, private deps: PersonalDeps) {
    this.hot = new HotFolder((name, data) => this.ingestHot(name, data), { log: deps.log });
  }

  async owner(): Promise<{ orgId: string; userId: string } | null> {
    const r = await this.db.query("SELECT org_id, id FROM users WHERE role = 'admin' AND active ORDER BY created_at LIMIT 1");
    return r.rows[0] ? { orgId: r.rows[0].org_id, userId: r.rows[0].id } : null;
  }

  private async ingestHot(name: string, data: Buffer) {
    const o = await this.owner();
    if (!o) throw new Error('Legajo aún no está configurado');
    return ingestFile(this.ingest, { orgId: o.orgId, userId: o.userId, filename: name, mime: '', data, source: 'carpeta' });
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
    };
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

  /** Copia completa: base de datos y archivos, en una carpeta con fecha. Conserva las 10 últimas. */
  async backup(): Promise<string> {
    const s = await this.settings();
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dir = path.join(s.backupDir, `Legajo-copia-${stamp}`);
    try {
      await mkdir(dir, { recursive: true });
      const blob = await this.deps.dumpDb();
      await writeFile(path.join(dir, 'basedatos.tar.gz'), Buffer.from(await blob.arrayBuffer()));
      await cp(this.deps.filesDir, path.join(dir, 'archivos'), { recursive: true, force: true }).catch(e => {
        if ((e as { code?: string }).code !== 'ENOENT') throw e;
      });
      await writeFile(path.join(dir, 'LEEME.txt'),
        'Copia de seguridad de Legajo.\r\nPara recuperarla: abre Legajo, menú Archivo → «Restaurar una copia…» y elige esta carpeta.\r\n' +
        'Contiene todos tus documentos: guárdala en un lugar seguro (disco externo, OneDrive).\r\n');
      const old = (await readdir(s.backupDir)).filter(n => n.startsWith('Legajo-copia-')).sort().reverse().slice(KEEP_BACKUPS);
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

/** Comprueba que una carpeta es una copia de Legajo válida. */
export async function isBackup(dir: string): Promise<boolean> {
  try { return (await stat(path.join(dir, 'basedatos.tar.gz'))).isFile(); } catch { return false; }
}

/**
 * Restaura una copia. Se llama con Legajo parado. Lo actual no se borra: se aparta con la fecha.
 */
export async function restoreBackup(backupDir: string, dataDir: string, filesDir: string): Promise<void> {
  if (!(await isBackup(backupDir))) throw new Error('Esa carpeta no es una copia de Legajo');
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  for (const d of [dataDir, filesDir]) await rename(d, `${d}-antes-de-restaurar-${stamp}`).catch(() => undefined);
  const dump = await readFile(path.join(backupDir, 'basedatos.tar.gz'));
  await mkdir(path.dirname(dataDir), { recursive: true });
  const db = await createPglite(dataDir, new Blob([dump]));
  await db.end();
  await mkdir(filesDir, { recursive: true });
  await cp(path.join(backupDir, 'archivos'), filesDir, { recursive: true }).catch(e => {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  });
}

const Setup = z.object({
  orgName: z.string().trim().min(2).max(120),
  sector: z.enum(['despacho', 'empresa']),
  name: z.string().trim().min(2).max(120),
});
const SettingsPatch = z.object({
  hotFolder: z.string().trim().min(1).max(500).optional(),
  hotFolderEnabled: z.boolean().optional(),
  backupDir: z.string().trim().min(1).max(500).optional(),
  backupEnabled: z.boolean().optional(),
});

export const personalRoutes = (db: Db, p: Personal, cookie: { secure: boolean; days: number }): FastifyPluginAsync => async (app) => {
  app.get('/edition', async () => ({ edition: 'personal', needsSetup: !(await p.owner()) }));

  app.post('/setup', async (req, reply) => {
    if (await p.owner()) throw new HttpError(409, 'Legajo ya está configurado');
    const b = Setup.parse(req.body);
    // Sin contraseña de uso: se genera una aleatoria que nadie conoce.
    const hash = await hashPassword(randomBytes(24).toString('base64url'));
    const userId = await tx(db, c => createOrg(c, { orgName: b.orgName, sector: b.sector, name: b.name, email: 'local@legajo.local', passwordHash: hash, ip: req.ip }));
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

  app.post('/personal/backup', async (req) => {
    requireRole(req, 'admin');
    try {
      return { dir: await p.backup() };
    } catch (e) {
      throw new HttpError(500, `No se ha podido hacer la copia: ${(e as Error).message}`);
    }
  });
};
