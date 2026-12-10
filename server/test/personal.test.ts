import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync, existsSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPglite, type PgliteDb } from '../src/pglite.js';
import { runMigrations } from '../src/migrate.js';
import { DiskStorage } from '../src/storage.js';
import { createTesseract, type OcrEngine } from '../src/ocr.js';
import { Personal, personalSessionToken, restoreBackup } from '../src/personal.js';
import { Client } from './helpers.js';
import { makeScannedPdf, TALLER } from './fixtures.js';

const root = mkdtempSync(path.join(tmpdir(), 'docuord-personal-'));
const dataDir = path.join(root, 'datos'), filesDir = path.join(root, 'archivos');
const hotDir = path.join(root, 'Entrada'), backupDir = path.join(root, 'Copias');
let app: FastifyInstance, db: PgliteDb, personal: Personal, ocr: OcrEngine, c: Client;

beforeAll(async () => {
  db = await createPglite(dataDir);
  await runMigrations(db);
  ocr = createTesseract();
  const storage = new DiskStorage(filesDir);
  personal = new Personal(db, { db, storage, ai: null, ocr, aiMaxChars: 0 },
    { dumpDb: () => db.dump(), filesDir, defaults: { hotFolder: hotDir, backupDir } });
  app = await buildApp({ db, storage, ai: null, ocr, cookieSecure: false, sessionDays: 30, maxUploadBytes: 50e6, aiMaxChars: 0, signupOpen: false, personal });
  c = new Client(app);
});
afterAll(async () => { personal.stop(); await app.close(); await ocr.close(); await db.end(); });

describe('edición personal', () => {
  it('pide configuración la primera vez y no tiene alta de cuentas', async () => {
    expect((await c.req('GET', '/api/edition')).body).toEqual({ edition: 'personal', needsSetup: true, locked: false });
    expect((await c.req('POST', '/api/signup', { orgName: 'X', sector: 'empresa', name: 'X', email: 'x@x.es', password: '1234567890' })).status).toBe(403);
  });

  it('se configura con nombre y tipo, sin contraseña', async () => {
    expect((await c.req('POST', '/api/setup', { orgName: 'Despacho Gil', sector: 'despacho', name: 'Ana Gil' })).status).toBe(201);
    const me = await c.req('GET', '/api/me');
    expect(me.body.org).toMatchObject({ name: 'Despacho Gil', edition: 'personal', ai_available: false });
    expect((await c.req('POST', '/api/setup', { orgName: 'Otra', sector: 'empresa', name: 'Otro' })).status).toBe(409);
    expect(await personalSessionToken(db, 1)).toMatch(/^[\w-]{40,}$/);
  });

  it('contraseña opcional al abrir, con código de recuperación', async () => {
    const set = await c.req('POST', '/api/personal/lock', { password: '4821' });
    expect(set.status).toBe(200);
    const code: string = set.body.recoveryCode;
    expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    expect((await c.req('GET', '/api/edition')).body.locked).toBe(true);
    expect(JSON.stringify((await c.req('GET', '/api/personal')).body)).not.toContain('scrypt');
    // Cambiarla exige la actual.
    expect((await c.req('POST', '/api/personal/lock', { password: 'otra' })).status).toBe(403);
    // Al abrir, sin sesión, hace falta la contraseña.
    const fresh = new Client(app);
    expect((await fresh.req('GET', '/api/me')).status).toBe(401);
    expect((await fresh.req('POST', '/api/unlock', { password: '0000' })).status).toBe(401);
    expect((await fresh.req('POST', '/api/unlock', { password: '4821' })).body).toEqual({ ok: true, recovered: false });
    expect((await fresh.req('GET', '/api/me')).status).toBe(200);
    // El código de recuperación también abre (en minúsculas y sin guiones) y quita la contraseña.
    const other = new Client(app);
    expect((await other.req('POST', '/api/unlock', { password: code.toLowerCase().replace(/-/g, '') })).body.recovered).toBe(true);
    expect((await c.req('GET', '/api/edition')).body.locked).toBe(false);
    // Ponerla y quitarla con la actual.
    await c.req('POST', '/api/personal/lock', { password: 'clave-larga' });
    expect((await c.req('POST', '/api/personal/lock', { password: null, current: 'clave-larga' })).body).toEqual({ locked: false });
  });

  it('las subcarpetas de la carpeta caliente archivan directamente en su archivador', async () => {
    personal.hot.stop();
    (personal.hot.status as { dir: string }).dir = hotDir;
    expect((await c.req('POST', '/api/personal/hot-subfolders')).body.created).toBeGreaterThan(5);
    expect(existsSync(path.join(hotDir, 'Notificaciones judiciales'))).toBe(true);
    const cabs = (await c.req('GET', '/api/cabinets')).body.cabinets;
    const poderes = cabs.find((x: { slug: string }) => x.slug === 'poderes');
    // Un texto que por sus palabras iría a Facturas, dejado en la subcarpeta de Poderes.
    const file = path.join(hotDir, 'Poderes y escrituras', 'escaneo-77.txt');
    writeFileSync(file, 'FACTURA nº 77. Base imponible 100. IVA 21 %. Total a pagar 121 €.');
    const old = new Date(Date.now() - 60_000);
    utimesSync(file, old, old);
    expect((await personal.hot.scan()) + (await personal.hot.scan())).toBe(1);
    const last = personal.hot.status.recent[0];
    expect(last).toMatchObject({ result: 'archivado', name: path.join('Poderes y escrituras', 'escaneo-77.txt') });
    const doc = (await c.req('GET', `/api/documents/${last.id}`)).body.document;
    expect(doc).toMatchObject({ cabinet_id: poderes.id, classified_by: 'manual' });
    expect(existsSync(file)).toBe(false);
  });

  it('rechaza peticiones que no van dirigidas a este equipo', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/edition', headers: { host: 'atacante.example:3000' } });
    expect(res.statusCode).toBe(403);
  });

  it('la carpeta caliente lee un PDF escaneado con OCR y lo archiva', async () => {
    const s = (await c.req('GET', '/api/personal')).body;
    expect(s.settings).toMatchObject({ hotFolder: hotDir, hotFolderEnabled: true });
    personal.hot.stop(); // revisiones manuales en la prueba
    (personal.hot.status as { dir: string }).dir = hotDir;
    const file = path.join(hotDir, 'SCAN_0001.pdf');
    writeFileSync(file, makeScannedPdf(TALLER));
    const old = new Date(Date.now() - 60_000);
    utimesSync(file, old, old);
    // La primera vez que lo ve solo apunta su tamaño; lo coge en la revisión siguiente.
    expect((await personal.hot.scan()) + (await personal.hot.scan())).toBe(1);
    expect(existsSync(file)).toBe(false);
    expect(personal.hot.status.recent[0]).toMatchObject({ name: 'SCAN_0001.pdf', result: 'archivado' });
    const list = await c.req('GET', '/api/documents?q=furgoneta');
    expect(list.body.total).toBe(1);
    const d = list.body.documents[0];
    expect(d.source).toBe('carpeta');
    expect(d.fields).toMatchObject({ fecha: '2026-11-21', importe: 423.5, nif: ['B44444444'] });
    const month = readdirSync(path.join(hotDir, 'Procesados'))[0];
    expect(readdirSync(path.join(hotDir, 'Procesados', month))).toContain('SCAN_0001.pdf');
  }, 60_000);

  it('no coge un archivo que la copiadora aún está escribiendo', async () => {
    const file = path.join(hotDir, 'SCAN_0002.pdf');
    writeFileSync(file, '%PDF-1.4 a medias');
    await personal.hot.scan();
    writeFileSync(file, '%PDF-1.4 a medias, ya más grande');
    const old = new Date(Date.now() - 60_000);
    utimesSync(file, old, old);
    expect(await personal.hot.scan()).toBe(0); // el tamaño ha cambiado: aún no
    expect(await personal.hot.scan()).toBe(1);
  });

  it('un archivo repetido se aparta como duplicado', async () => {
    const file = path.join(hotDir, 'SCAN_0003.pdf');
    writeFileSync(file, makeScannedPdf(TALLER));
    const old = new Date(Date.now() - 60_000);
    utimesSync(file, old, old);
    await personal.hot.scan(); await personal.hot.scan();
    expect(personal.hot.status.recent[0]).toMatchObject({ name: 'SCAN_0003.pdf', result: 'duplicado' });
  }, 60_000);

  it('hace una copia de seguridad y la restaura', async () => {
    const r = await c.req('POST', '/api/personal/backup');
    expect(r.status).toBe(200);
    expect(readdirSync(r.body.dir).sort()).toEqual(['LEEME.txt', 'archivos', 'basedatos.tar.gz']);
    const restored = path.join(root, 'restaurado');
    await restoreBackup(r.body.dir, path.join(restored, 'datos'), path.join(restored, 'archivos'));
    const db2 = await createPglite(path.join(restored, 'datos'));
    const n = await db2.query('SELECT count(*)::int AS n FROM documents');
    expect(n.rows[0].n).toBe(3); // los de las pruebas anteriores de la carpeta caliente
    const key = (await db2.query("SELECT storage_key FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.source = 'carpeta' AND v.mime = 'application/pdf' LIMIT 1")).rows[0].storage_key;
    expect(readFileSync(path.join(restored, 'archivos', key)).subarray(0, 5).toString()).toBe('%PDF-');
    await db2.end();
  }, 60_000);
});
