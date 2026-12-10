import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { ZodError } from 'zod';
import type { Db } from './db.js';
import type { Storage } from './storage.js';
import type { AiClassifier } from './classify/ai.js';
import type { OcrEngine } from './ocr.js';
import { COOKIE, loadSession } from './auth.js';
import { HttpError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { documentRoutes } from './routes/documents.js';
import { personalRoutes, type Personal } from './personal.js';

export interface AppDeps {
  db: Db;
  storage: Storage;
  ai: AiClassifier | null;
  ocr: OcrEngine | null;
  cookieSecure: boolean;
  sessionDays: number;
  maxUploadBytes: number;
  aiMaxChars: number;
  signupOpen: boolean;
  webDir?: string;
  logger?: boolean;
  /** Edición personal de escritorio: un usuario, carpeta caliente y copias. */
  personal?: Personal;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true, bodyLimit: 1024 * 1024 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: deps.maxUploadBytes, files: 20 } });

  // Protección CSRF: toda petición que cambia datos debe llevar la cabecera X-DocuOrd,
  // que un formulario de otro sitio no puede enviar.
  app.addHook('onRequest', async (req) => {
    // En el escritorio solo se aceptan peticiones dirigidas a este equipo (evita el «DNS rebinding»).
    if (deps.personal && !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '')) throw new HttpError(403, 'Acceso no permitido');
    if (req.url.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-docuord'] !== '1') {
      throw new HttpError(403, 'Falta la cabecera X-DocuOrd');
    }
    const token = req.cookies[COOKIE];
    if (token) req.user = await loadSession(deps.db, token);
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof ZodError) return reply.code(400).send({ error: 'Datos no válidos', issues: err.issues.map(i => `${i.path.join('.')}: ${i.message}`) });
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send({ error: 'Archivo demasiado grande' });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: e.message });
    req.log.error(err);
    if (process.env.DOCUORD_DEBUG) console.error(err);
    return reply.code(500).send({ error: 'Error interno' });
  });

  await app.register(authRoutes(deps), { prefix: '/api' });
  await app.register(adminRoutes(deps), { prefix: '/api' });
  await app.register(documentRoutes(deps), { prefix: '/api' });
  if (deps.personal) await app.register(personalRoutes(deps.db, deps.personal, { secure: deps.cookieSecure, days: deps.sessionDays }), { prefix: '/api' });
  else app.get('/api/edition', async () => ({ edition: 'cloud', needsSetup: false }));
  app.get('/api/health', async () => ({ ok: true }));

  if (deps.webDir && existsSync(deps.webDir)) {
    await app.register(fastifyStatic, { root: deps.webDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'No encontrado' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
