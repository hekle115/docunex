import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';
import { runMigrations } from './migrate.js';
import { refreshFields } from './refresh.js';
import { EncryptedDiskStorage } from './storage.js';
import { createClaudeClassifier } from './classify/ai.js';
import { createTesseract } from './ocr.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = createPool(config.databaseUrl);
await runMigrations(db);
const app = await buildApp({
  db,
  storage: new EncryptedDiskStorage(config.storageDir, config.storageKey),
  ai: config.ai.enabled ? createClaudeClassifier(config.ai.model) : null,
  ocr: process.env.DOCUORD_OCR === 'false' ? null : createTesseract(),
  cookieSecure: config.cookieSecure,
  sessionDays: config.sessionDays,
  maxUploadBytes: config.maxUploadBytes,
  aiMaxChars: config.ai.maxChars,
  signupOpen: process.env.DOCUORD_SIGNUP_OPEN !== 'false',
  webDir: path.resolve(here, '../../web/dist'),
  logger: true,
});
await app.listen({ port: config.port, host: '0.0.0.0' });
// Relee los importes de los documentos guardados con una versión anterior (en segundo plano).
refreshFields(db).then(n => { if (n) console.log(`Campos releídos: ${n}`); }, e => console.error('Releer campos:', e));
console.log(`DocuOrd en http://localhost:${config.port} · IA ${config.ai.enabled ? `activada (${config.ai.model})` : 'desactivada (sin ANTHROPIC_API_KEY)'}`);
