import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import { forbidden, HttpError } from './errors.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export type Role = 'admin' | 'editor' | 'lector';
export interface SessionUser {
  id: string;
  orgId: string;
  email: string;
  name: string;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

export const COOKIE = 'docuord_sid';

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, salt, key] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), expected.length);
  return timingSafeEqual(expected, got);
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(db: Db, userId: string, days: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [sha(token), userId, days]);
  return token;
}

export async function destroySession(db: Db, token: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha(token)]);
}

export async function loadSession(db: Db, token: string): Promise<SessionUser | undefined> {
  const r = await db.query(
    `SELECT u.id, u.org_id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`, [sha(token)]);
  const u = r.rows[0];
  return u && { id: u.id, orgId: u.org_id, email: u.email, name: u.name, role: u.role };
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'Inicia sesión');
  return req.user;
}

const RANK: Record<Role, number> = { lector: 0, editor: 1, admin: 2 };
export function requireRole(req: FastifyRequest, min: Role): SessionUser {
  const u = requireUser(req);
  if (RANK[u.role] < RANK[min]) throw forbidden();
  return u;
}

/** Límite sencillo de intentos de inicio de sesión por IP y correo. */
const attempts = new Map<string, { n: number; until: number }>();
export function checkLoginRate(key: string): void {
  const a = attempts.get(key);
  if (a && a.until > Date.now() && a.n >= 5) throw new HttpError(429, 'Demasiados intentos. Prueba en unos minutos.');
}
export function recordLoginFailure(key: string): void {
  const a = attempts.get(key);
  const fresh = !a || a.until < Date.now();
  attempts.set(key, { n: fresh ? 1 : a!.n + 1, until: Date.now() + 10 * 60_000 });
}
export function clearLoginFailures(key: string): void {
  attempts.delete(key);
}

export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean, days: number): void {
  reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: days * 86400 });
}
