import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync, existsSync, readFileSync, utimesSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPglite, type PgliteDb } from '../src/pglite.js';
import { runMigrations } from '../src/migrate.js';
import { SealedDiskStorage } from '../src/storage.js';
import { createTesseract, type OcrEngine } from '../src/ocr.js';
import { Personal, keyForBackup, recoveryCode, restoreBackup } from '../src/personal.js';
import { isSealed, keyId, newVault, seal, sealExisting, unseal, unwrapKey, wrapKey } from '../src/vault.js';
import { Client } from './helpers.js';

describe('cifrado (piezas)', () => {
  it('cifra y descifra; deja pasar lo que no está cifrado', () => {
    const v = newVault(recoveryCode());
    const data = Buffer.from('%PDF-1.4 contrato confidencial');
    const s = seal(v.key, data, 'a/b');
    expect(isSealed(s)).toBe(true);
    expect(s.includes(Buffer.from('confidencial'))).toBe(false);
    expect(unseal(v.key, s, 'a/b')).toEqual(data);
    expect(unseal(v.key, data, 'a/b')).toEqual(data); // archivo antiguo sin cifrar
    expect(() => unseal(v.key, s, 'otro/nombre')).toThrow(); // atado a su nombre
    const tampered = Buffer.from(s); tampered[tampered.length - 1] ^= 1;
    expect(() => unseal(v.key, tampered, 'a/b')).toThrow();
  });

  it('la clave se recupera solo con el código (sin importar guiones ni mayúsculas)', () => {
    const v = newVault(recoveryCode());
    const w = wrapKey(v);
    expect(JSON.stringify(w)).not.toContain(v.key.toString('base64'));
    expect(unwrapKey(w, v.code.toLowerCase().replace(/-/g, ''))).toEqual(v.key);
    expect(() => unwrapKey(w, 'AAAA-BBBB-CCCC-DDDD')).toThrow('Código incorrecto');
    expect(w.id).toBe(keyId(v.key));
  });

  it('cifra los archivos que había antes de activar el cifrado', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'docuord-seal-'));
    const org = '11111111-1111-1111-1111-111111111111', name = '22222222-2222-2222-2222-222222222222';
    mkdirSync(path.join(dir, org));
    writeFileSync(path.join(dir, org, name), 'texto plano');
    const v = newVault(recoveryCode());
    expect(await sealExisting(dir, v.key)).toBe(1);
    expect(await sealExisting(dir, v.key)).toBe(0); // no cifra dos veces
    const st = new SealedDiskStorage(dir, v.key);
    expect((await st.get(`${org}/${name}`)).toString()).toBe('texto plano');
    expect(readdirSync(path.join(dir, org))).toEqual([name]); // sin temporales
  });
});

const root = mkdtempSync(path.join(tmpdir(), 'docuord-cifrado-'));
const dataDir = path.join(root, 'datos'), filesDir = path.join(root, 'archivos');
const hotDir = path.join(root, 'Entrada'), backupDir = path.join(root, 'Copias');
const vault = newVault(recoveryCode());
let app: FastifyInstance, db: PgliteDb, personal: Personal, ocr: OcrEngine, c: Client;

beforeAll(async () => {
  db = await createPglite(dataDir);
  await runMigrations(db);
  ocr = createTesseract();
  const storage = new SealedDiskStorage(filesDir, vault.key);
  personal = new Personal(db, { db, storage, ai: null, ocr, aiMaxChars: 0 },
    { dumpDb: () => db.dump(), filesDir, vault, defaults: { hotFolder: hotDir, backupDir } });
  app = await buildApp({ db, storage, ai: null, ocr, cookieSecure: false, sessionDays: 30, maxUploadBytes: 50e6, aiMaxChars: 0, signupOpen: false, personal });
  c = new Client(app);
  expect((await c.req('POST', '/api/setup', { orgName: 'Colegio Sol', sector: 'colegio', name: 'Eva Sol' })).status).toBe(201);
  personal.hot.stop(); // revisiones manuales en la prueba
  (personal.hot.status as { dir: string }).dir = hotDir;
});
afterAll(async () => { personal.stop(); await app.close(); await ocr.close(); await db.end(); });

describe('edición personal cifrada', () => {
  it('guarda el documento cifrado en disco y lo sirve descifrado; borra el original escaneado', async () => {
    expect((await c.req('GET', '/api/personal/vault')).body).toEqual({ encrypted: true, code: vault.code });
    expect((await c.req('GET', '/api/personal')).body.settings.keepOriginals).toBe(false);
    mkdirSync(hotDir, { recursive: true });
    const file = path.join(hotDir, 'boletin.txt');
    writeFileSync(file, 'Boletín de notas del alumno Pablo Ruiz, 2º ESO. Evaluación final.');
    const old = new Date(Date.now() - 60_000);
    utimesSync(file, old, old);
    expect((await personal.hot.scan()) + (await personal.hot.scan())).toBe(1);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(path.join(hotDir, 'Procesados'))).toBe(false); // no queda copia sin cifrar
    const id = personal.hot.status.recent[0].id;
    const org = readdirSync(filesDir)[0];
    const stored = readdirSync(path.join(filesDir, org)).map(n => readFileSync(path.join(filesDir, org, n)));
    expect(stored.length).toBeGreaterThan(0);
    for (const b of stored) {
      expect(b.subarray(0, 4).toString()).toBe('DNX1');
      expect(b.includes(Buffer.from('Pablo'))).toBe(false);
    }
    const dl = await app.inject({ method: 'GET', url: `/api/documents/${id}/file`, headers: { 'x-docuord': '1', cookie: c.cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toContain('Pablo Ruiz');
  });

  it('con «guardar originales» activado los deja en Procesados', async () => {
    expect((await c.req('PATCH', '/api/personal', { keepOriginals: true })).body.settings.keepOriginals).toBe(true);
    personal.hot.stop();
    const file = path.join(hotDir, 'acta.txt');
    writeFileSync(file, 'Acta del claustro de profesores.');
    const old = new Date(Date.now() - 60_000);
    utimesSync(file, old, old);
    expect((await personal.hot.scan()) + (await personal.hot.scan())).toBe(1);
    const month = readdirSync(path.join(hotDir, 'Procesados'))[0];
    expect(readdirSync(path.join(hotDir, 'Procesados', month))).toContain('acta.txt');
    await c.req('PATCH', '/api/personal', { keepOriginals: false });
  });

  it('la copia va cifrada con la clave envuelta, y se restaura con la clave del equipo o con el código', async () => {
    const r = await c.req('POST', '/api/personal/backup');
    expect(r.status).toBe(200);
    expect(readdirSync(r.body.dir).sort()).toEqual(['LEEME.txt', 'archivos', 'basedatos.cifrado', 'clave.json']);
    expect(readFileSync(path.join(r.body.dir, 'basedatos.cifrado')).subarray(0, 4).toString()).toBe('DNX1');

    // Mismo equipo: no pide código.
    expect(await keyForBackup(r.body.dir, vault)).toEqual({ vault, needsCode: false });
    // Otro equipo: pide código; uno malo no vale y no toca nada.
    const other = newVault(recoveryCode());
    expect((await keyForBackup(r.body.dir, other)).needsCode).toBe(true);
    await expect(keyForBackup(r.body.dir, other, 'AAAA-BBBB-CCCC-DDDD')).rejects.toThrow('Código incorrecto');
    const restored = path.join(root, 'restaurado');
    await expect(restoreBackup(r.body.dir, path.join(restored, 'datos'), path.join(restored, 'archivos'))).rejects.toThrow(/cifrada/);
    expect(existsSync(restored)).toBe(false);

    const { vault: got } = await keyForBackup(r.body.dir, other, vault.code);
    expect(got!.key).toEqual(vault.key);
    await restoreBackup(r.body.dir, path.join(restored, 'datos'), path.join(restored, 'archivos'), got);
    const db2 = await createPglite(path.join(restored, 'datos'));
    expect((await db2.query('SELECT count(*)::int AS n FROM documents')).rows[0].n).toBe(2);
    const key = (await db2.query("SELECT storage_key FROM document_versions LIMIT 1")).rows[0].storage_key as string;
    await db2.end();
    const st = new SealedDiskStorage(path.join(restored, 'archivos'), got!.key);
    expect((await st.get(key)).length).toBeGreaterThan(0);
  }, 60_000);
});
