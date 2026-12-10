import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { tx } from '../db.js';
import { audit } from '../audit.js';
import { createOrg } from '../orgs.js';
import { labelsFor, SECTOR_IDS, SECTORS } from '../sectors.js';
import { HttpError } from '../errors.js';
import {
  COOKIE, checkLoginRate, clearLoginFailures, createSession, destroySession, hashPassword,
  recordLoginFailure, requireUser, setSessionCookie, verifyPassword,
} from '../auth.js';

export const Password = z.string().min(10, 'La contraseña debe tener al menos 10 caracteres').max(200);
const Email = z.string().trim().toLowerCase().email().max(200);

const Signup = z.object({
  orgName: z.string().trim().min(2).max(120),
  sector: z.enum(SECTOR_IDS),
  name: z.string().trim().min(2).max(120),
  email: Email,
  password: Password,
});
const Login = z.object({ email: Email, password: z.string().max(200) });

export const authRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db } = deps;

  app.post('/signup', async (req, reply) => {
    if (!deps.signupOpen) throw new HttpError(403, 'El alta está cerrada');
    const body = Signup.parse(req.body);
    const exists = await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [body.email]);
    if (exists.rowCount) throw new HttpError(409, 'Ya existe una cuenta con ese correo');
    const hash = await hashPassword(body.password);
    const userId = await tx(db, c => createOrg(c, { orgName: body.orgName, sector: body.sector, name: body.name, email: body.email, passwordHash: hash, ip: req.ip }));
    setSessionCookie(reply, await createSession(db, userId, deps.sessionDays), deps.cookieSecure, deps.sessionDays);
    return reply.code(201).send({ ok: true });
  });

  app.post('/login', async (req, reply) => {
    const body = Login.parse(req.body);
    const key = `${req.ip}|${body.email}`;
    checkLoginRate(key);
    const r = await db.query('SELECT id, org_id, password_hash, active FROM users WHERE lower(email) = $1', [body.email]);
    const u = r.rows[0];
    if (!u || !u.active || !(await verifyPassword(body.password, u.password_hash))) {
      recordLoginFailure(key);
      if (u) await audit(db, { orgId: u.org_id, userId: u.id, action: 'sesion.fallida', ip: req.ip });
      throw new HttpError(401, 'Correo o contraseña incorrectos');
    }
    clearLoginFailures(key);
    await audit(db, { orgId: u.org_id, userId: u.id, action: 'sesion.inicio', ip: req.ip });
    setSessionCookie(reply, await createSession(db, u.id, deps.sessionDays), deps.cookieSecure, deps.sessionDays);
    return { ok: true };
  });

  app.post('/logout', async (req, reply) => {
    const token = req.cookies[COOKIE];
    if (token) await destroySession(db, token);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', async (req) => {
    const user = requireUser(req);
    const { labels, ...org } = (await db.query('SELECT id, name, sector, ai_mode, ai_threshold, tax_id, labels FROM orgs WHERE id = $1', [user.orgId])).rows[0];
    return { user, org: { ...org, labels: labelsFor(org.sector, labels), ai_available: !!deps.ai, edition: deps.personal ? 'personal' : 'cloud' } };
  });

  // Tipos de organización para los formularios de alta y de ajustes.
  app.get('/sectors', async () => {
    return { sectors: SECTOR_IDS.map(id => ({ id, name: SECTORS[id].name, labels: SECTORS[id].labels })) };
  });
};
