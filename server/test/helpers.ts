import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPool, type Db } from '../src/db.js';
import { runMigrations } from '../src/migrate.js';
import { EncryptedDiskStorage } from '../src/storage.js';
import { createPglite } from '../src/pglite.js';
import type { AiAnswer, AiClassifier } from '../src/classify/ai.js';
import type { OcrEngine } from '../src/ocr.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://legajo:legajo@localhost:5432/legajo_test';

export class FakeAi implements AiClassifier {
  model = 'modelo-de-prueba';
  calls: string[] = [];
  answer: AiAnswer | null = null;
  async classify(text: string) {
    this.calls.push(text);
    return this.answer;
  }
}

export async function setup(opts: { ocr?: OcrEngine } = {}): Promise<{ app: FastifyInstance; db: Db; ai: FakeAi }> {
  // LEGAJO_TEST_DB=pglite prueba con la base de datos integrada de la edición de escritorio.
  const db = process.env.LEGAJO_TEST_DB === 'pglite' ? await createPglite() : createPool(TEST_DB);
  if (process.env.LEGAJO_TEST_DB !== 'pglite') await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db);
  const ai = new FakeAi();
  const app = await buildApp({
    db, ai, ocr: opts.ocr ?? null,
    storage: new EncryptedDiskStorage(mkdtempSync(path.join(tmpdir(), 'legajo-')), randomBytes(32)),
    cookieSecure: false, sessionDays: 1, maxUploadBytes: 5 * 1024 * 1024, aiMaxChars: 6000, signupOpen: true,
  });
  return { app, db, ai };
}

/** Cliente con cookie de sesión. */
export class Client {
  cookie = '';
  constructor(private app: FastifyInstance) {}
  async req(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) {
    const res = await this.app.inject({
      method, url,
      headers: { 'x-legajo': '1', cookie: this.cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers['set-cookie'];
    if (set) this.cookie = (Array.isArray(set) ? set[0] : set).split(';')[0];
    return { status: res.statusCode, body: res.headers['content-type']?.includes('json') ? res.json() : res.body, raw: res };
  }
  async upload(url: string, files: Array<{ name: string; content: string | Buffer; type?: string }>) {
    const form = new FormData();
    for (const f of files) form.append('file', new Blob([f.content], { type: f.type ?? 'text/plain' }), f.name);
    const res = await this.app.inject({ method: 'POST', url, headers: { 'x-legajo': '1', cookie: this.cookie }, payload: form });
    return { status: res.statusCode, body: res.json() };
  }
}

export async function signup(app: FastifyInstance, sector: 'empresa' | 'despacho', email: string) {
  const c = new Client(app);
  const r = await c.req('POST', '/api/signup', { orgName: `Org ${email}`, sector, name: 'Admin', email, password: 'contraseña-segura' });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return c;
}
