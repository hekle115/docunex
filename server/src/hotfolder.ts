import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Carpeta caliente: lo que la copiadora (o el usuario) deja en la carpeta se archiva solo.
 * Un archivo se coge cuando su tamaño no ha cambiado entre dos revisiones y lleva unos segundos quieto,
 * para no leerlo mientras la copiadora aún lo está escribiendo. Después se mueve a «Procesados»
 * (o a «Errores», con un .txt que explica el fallo).
 * Las subcarpetas cuentan: lo que entra en «Entrada\Facturas» se archiva en el archivador «Facturas».
 */
const RESERVED = new Set(['procesados', 'errores']);
const MAX_DEPTH = 4;
export const HOT_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png', '.txt'];

export interface HotFileResult { status: 'created' | 'duplicate'; id: string; cabinetId?: string | null }
export interface HotFolderStatus {
  dir: string | null;
  running: boolean;
  lastScan: string | null;
  processed: number;
  recent: Array<{ name: string; at: string; result: 'archivado' | 'por confirmar' | 'duplicado' | 'error'; error?: string; id?: string }>;
  error: string | null;
}

export class HotFolder {
  private timer: NodeJS.Timeout | null = null;
  private seen = new Map<string, number>(); // nombre → tamaño en la revisión anterior
  private current: Promise<number> | null = null;
  readonly status: HotFolderStatus = { dir: null, running: false, lastScan: null, processed: 0, recent: [], error: null };

  constructor(
    private onFile: (name: string, data: Buffer, folders: string[]) => Promise<HotFileResult>,
    private opts: { intervalMs?: number; minAgeMs?: number; log?: (msg: string) => void; keepOriginals?: () => Promise<boolean> | boolean } = {},
  ) {}

  start(dir: string): void {
    this.stop();
    this.status.dir = dir;
    this.status.running = true;
    this.status.error = null;
    this.seen.clear();
    const tick = () => { this.scan().finally(() => { if (this.status.running) this.timer = setTimeout(tick, this.opts.intervalMs ?? 5000); }); };
    tick();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.status.running = false;
  }

  /** Una revisión de la carpeta. Devuelve cuántos archivos se han procesado. */
  async scan(): Promise<number> {
    // Si ya hay una revisión en marcha, se espera a que termine y se hace otra.
    while (this.current) await this.current.catch(() => undefined);
    this.current = this.doScan();
    try { return await this.current; } finally { this.current = null; }
  }

  private async doScan(): Promise<number> {
    const dir = this.status.dir;
    if (!dir) return 0;
    let n = 0;
    try {
      await mkdir(dir, { recursive: true });
      const now = Date.now();
      const present = new Set<string>();
      const walk = async (folders: string[]): Promise<void> => {
        const here = path.join(dir, ...folders);
        const entries = await readdir(here, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
          if (e.name.startsWith('.') || e.name.startsWith('~$')) continue;
          if (e.isDirectory()) {
            if (folders.length === 0 && RESERVED.has(e.name.toLowerCase())) continue;
            if (folders.length + 1 < MAX_DEPTH) await walk([...folders, e.name]);
            continue;
          }
          if (!e.isFile() || !HOT_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) continue;
          const key = path.join(...folders, e.name);
          present.add(key);
          const full = path.join(here, e.name);
          const st = await stat(full);
          const before = this.seen.get(key);
          this.seen.set(key, st.size);
          // Aún se está escribiendo: tamaño distinto al de la revisión anterior, o modificado hace muy poco.
          if (before !== st.size || st.size === 0 || now - st.mtimeMs < (this.opts.minAgeMs ?? 3000)) continue;
          await this.process(dir, folders, e.name, full);
          this.seen.delete(key);
          n++;
        }
      };
      await walk([]);
      for (const k of this.seen.keys()) if (!present.has(k)) this.seen.delete(k);
      this.status.error = null;
    } catch (err) {
      this.status.error = `No se puede leer la carpeta: ${(err as Error).message}`;
    } finally {
      this.status.lastScan = new Date().toISOString();
    }
    return n;
  }

  private async process(dir: string, folders: string[], name: string, full: string): Promise<void> {
    const at = new Date().toISOString();
    const shown = [...folders, name].join(path.sep);
    try {
      const res = await this.onFile(name, await readFile(full), folders);
      // Ya está guardado en DocuOrd: el original se aparta en «Procesados» o se borra.
      if (await (this.opts.keepOriginals?.() ?? true)) await moveTo(full, path.join(dir, 'Procesados', at.slice(0, 7)), name);
      else await rm(full, { force: true });
      this.status.processed++;
      this.remember({ name: shown, at, id: res.id, result: res.status === 'duplicate' ? 'duplicado' : res.cabinetId ? 'archivado' : 'por confirmar' });
    } catch (err) {
      const msg = (err as Error).message;
      this.opts.log?.(`Error con ${shown}: ${msg}`);
      const dest = await moveTo(full, path.join(dir, 'Errores'), name).catch(() => null);
      if (dest) await writeFile(`${dest}.error.txt`, `${at}\n${msg}\n`).catch(() => undefined);
      this.remember({ name: shown, at, result: 'error', error: msg });
    }
  }

  private remember(r: HotFolderStatus['recent'][number]): void {
    this.status.recent.unshift(r);
    this.status.recent.length = Math.min(this.status.recent.length, 30);
  }
}

/** Mueve un archivo a una carpeta sin pisar otro del mismo nombre: «factura (2).pdf». */
async function moveTo(src: string, destDir: string, name: string): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const dest = path.join(destDir, i === 1 ? name : `${base} (${i})${ext}`);
    try { await stat(dest); } catch { await rename(src, dest); return dest; }
  }
}
