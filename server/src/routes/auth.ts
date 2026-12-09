import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { tx } from '../db.js';
import { audit } from '../audit.js';
import { DEFAULT_CABINETS } from '../defaults.js';
import { HttpError } from '../errors.js';
import {
  COOKIE, checkLoginRate, clearLoginFailures, createSession, destroySession, hashPassword,
  recordLoginFailure, requireUser, setSessionCookie, verifyPassword,
} from '../auth.js';

export const Password = z.string().min(10, 'La contraseña debe tener al menos 10 caracteres').max(200);
const Email = z.string().trim().toLowerCase().email().max(200);

const Signup = z.object({
  orgName: z.string().trim().min(2).max(120),
  sector: z.enum(['despacho', 'empresa']),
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
    const userId = await tx(db, async c => {
      const org = await c.query('INSERT INTO orgs (name, sector) VALUES ($1, $2) RETURNING id', [body.orgName, body.sector]);
      const orgId = org.rows[0].id;
      const u = await c.query("INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1,$2,$3,'admin',$4) RETURNING id",
        [orgId, body.email, body.name, hash]);
      let pos = 0;
      for (const cab of DEFAULT_CABINETS[body.sector]) {
        await c.query('INSERT INTO cabinets (org_id, slug, name, retention_years, ai_excluded, keywords, position) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [orgId, cab.slug, cab.name, cab.retention_years, cab.ai_excluded, cab.keywords, pos++]);
      }
      await audit(c, { orgId, userId: u.rows[0].id, action: 'organizacion.crear', ip: req.ip });
      return u.rows[0].id as string;
    });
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
    const org = (await db.query('SELECT id, name, sector, ai_mode, ai_threshold, tax_id FROM orgs WHERE id = $1', [user.orgId])).rows[0];
    return { user, org: { ...org, ai_available: !!deps.ai } };
  });
};
