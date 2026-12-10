import { randomBytes } from 'node:crypto';

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Falta la variable de entorno ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === 'production';

function storageKey(): Buffer {
  const raw = process.env.DOCUORD_STORAGE_KEY;
  if (raw) {
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('DOCUORD_STORAGE_KEY debe ser 32 bytes en base64');
    return key;
  }
  if (isProd) throw new Error('DOCUORD_STORAGE_KEY es obligatoria en producción');
  // En desarrollo, una clave efímera: los archivos no se podrán leer tras reiniciar.
  console.warn('[docuord] DOCUORD_STORAGE_KEY no definida: se usa una clave temporal (solo desarrollo)');
  return randomBytes(32);
}

export const config = {
  isProd,
  port: Number(env('PORT', '3000')),
  databaseUrl: env('DATABASE_URL', 'postgres://docuord:docuord@localhost:5432/docuord'),
  storageDir: env('DOCUORD_STORAGE_DIR', './data/files'),
  storageKey: storageKey(),
  maxUploadBytes: Number(env('DOCUORD_MAX_UPLOAD_MB', '50')) * 1024 * 1024,
  cookieSecure: env('DOCUORD_COOKIE_SECURE', isProd ? 'true' : 'false') === 'true',
  sessionDays: 14,
  ai: {
    enabled: Boolean(process.env.ANTHROPIC_API_KEY),
    model: env('DOCUORD_AI_MODEL', 'claude-opus-5-5'),
    maxChars: 6000,
  },
};
export type Config = typeof config;
