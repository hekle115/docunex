import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { audit } from '../audit.js';
import { hashPassword, requireRole, requireUser } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { normalizeNif } from '../classify/fields.js';
import { Password } from './auth.js';

const Id = z.object({ id: z.string().uuid() });
const OrgPatch = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  ai_mode: z.enum(['rules', 'mixed']).optional(),
  ai_threshold: z.number().min(0).max(1).optional(),
  tax_id: z.string().trim().max(20).optional(),
});
const CabinetBody = z.object({
  name: z.string().trim().min(1).max(80),
  retention_years: z.number().int().min(0).max(100),
  ai_excluded: z.boolean(),
  keywords: z.array(z.string().trim().min(2).max(60)).max(100),
});
const MatterBody = z.object({
  reference: z.string().trim().min(2).max(60),
  title: z.string().trim().min(2).max(200),
  client_name: z.string().trim().max(200).default(''),
  restricted: z.boolean().default(false),
  ai_excluded: z.boolean().default(false),
  closed: z.boolean().default(false),
});
const UserBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  name: z.string().trim().min(2).max(120),
  role: z.enum(['admin', 'editor', 'lector']),
  password: Password,
});
const UserPatch = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  role: z.enum(['admin', 'editor', 'lector']).optional(),
  active: z.boolean().optional(),
  password: Password.optional(),
});

function slugify(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'archivador';
}

export const adminRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db } = deps;

  app.patch('/org', async (req) => {
    const u = requireRole(req, 'admin');
    const body = OrgPatch.parse(req.body);
    if (body.ai_mode === 'mixed' && !deps.ai) throw badRequest('La IA no está configurada en este servidor');
    if (body.tax_id !== undefined) body.tax_id = normalizeNif(body.tax_id);
    const sets = Object.keys(body).map((k, i) => `${k} = $${i + 2}`);
    if (sets.length) await db.query(`UPDATE orgs SET ${sets.join(', ')} WHERE id = $1`, [u.orgId, ...Object.values(body)]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'organizacion.cambiar', detail: body, ip: req.ip });
    return { ok: true };
  });

  // ---- Archivadores
  app.get('/cabinets', async (req) => {
    const u = requireUser(req);
    const r = await db.query(
      `SELECT c.id, c.slug, c.name, c.retention_years, c.ai_excluded, c.keywords, c.position,
              (SELECT count(*)::int FROM documents d WHERE d.cabinet_id = c.id AND d.deleted_at IS NULL) AS count
       FROM cabinets c WHERE c.org_id = $1 ORDER BY c.position, c.name`, [u.orgId]);
    const inbox = await db.query('SELECT count(*)::int AS n FROM documents WHERE org_id = $1 AND cabinet_id IS NULL AND deleted_at IS NULL', [u.orgId]);
    return { cabinets: r.rows, inbox: inbox.rows[0].n };
  });

  app.post('/cabinets', async (req, reply) => {
    const u = requireRole(req, 'admin');
    const b = CabinetBody.parse(req.body);
    let slug = slugify(b.name);
    if ((await db.query('SELECT 1 FROM cabinets WHERE org_id = $1 AND slug = $2', [u.orgId, slug])).rowCount) slug = `${slug}-${Date.now().toString(36)}`;
    const r = await db.query(
      `INSERT INTO cabinets (org_id, slug, name, retention_years, ai_excluded, keywords, position)
       VALUES ($1,$2,$3,$4,$5,$6,(SELECT coalesce(max(position),0)+1 FROM cabinets WHERE org_id = $1)) RETURNING id`,
      [u.orgId, slug, b.name, b.retention_years, b.ai_excluded, b.keywords]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'archivador.crear', targetType: 'archivador', targetId: r.rows[0].id, detail: b, ip: req.ip });
    return reply.code(201).send({ id: r.rows[0].id });
  });

  app.patch('/cabinets/:id', async (req) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const b = CabinetBody.parse(req.body);
    const r = await db.query('UPDATE cabinets SET name=$3, retention_years=$4, ai_excluded=$5, keywords=$6 WHERE id=$1 AND org_id=$2',
      [id, u.orgId, b.name, b.retention_years, b.ai_excluded, b.keywords]);
    if (!r.rowCount) throw notFound('Archivador');
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'archivador.cambiar', targetType: 'archivador', targetId: id, detail: b, ip: req.ip });
    return { ok: true };
  });

  app.delete('/cabinets/:id', async (req) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const used = await db.query('SELECT 1 FROM documents WHERE cabinet_id = $1 AND org_id = $2 LIMIT 1', [id, u.orgId]);
    if (used.rowCount) throw new HttpError(409, 'El archivador tiene documentos; muévelos antes de borrarlo');
    const r = await db.query('DELETE FROM cabinets WHERE id = $1 AND org_id = $2', [id, u.orgId]);
    if (!r.rowCount) throw notFound('Archivador');
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'archivador.borrar', targetType: 'archivador', targetId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- Asuntos (expedientes)
  app.get('/matters', async (req) => {
    const u = requireUser(req);
    const r = await db.query(
      `SELECT m.*, (SELECT count(*)::int FROM documents d WHERE d.matter_id = m.id AND d.deleted_at IS NULL) AS count,
              coalesce((SELECT array_agg(user_id) FROM matter_members mm WHERE mm.matter_id = m.id), '{}') AS members
       FROM matters m WHERE m.org_id = $1
         AND (NOT m.restricted OR $2 OR EXISTS (SELECT 1 FROM matter_members mm WHERE mm.matter_id = m.id AND mm.user_id = $3))
       ORDER BY m.closed, m.reference`, [u.orgId, u.role === 'admin', u.id]);
    return { matters: r.rows };
  });

  app.post('/matters', async (req, reply) => {
    const u = requireRole(req, 'editor');
    const b = MatterBody.parse(req.body);
    const dup = await db.query('SELECT 1 FROM matters WHERE org_id = $1 AND lower(reference) = lower($2)', [u.orgId, b.reference]);
    if (dup.rowCount) throw new HttpError(409, 'Ya existe un asunto con esa referencia');
    const r = await db.query(
      'INSERT INTO matters (org_id, reference, title, client_name, restricted, ai_excluded, closed) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [u.orgId, b.reference, b.title, b.client_name, b.restricted, b.ai_excluded, b.closed]);
    // Quien crea un asunto restringido queda como miembro.
    if (b.restricted) await db.query('INSERT INTO matter_members VALUES ($1, $2)', [r.rows[0].id, u.id]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'asunto.crear', targetType: 'asunto', targetId: r.rows[0].id, detail: { reference: b.reference }, ip: req.ip });
    return reply.code(201).send({ id: r.rows[0].id });
  });

  app.patch('/matters/:id', async (req) => {
    const u = requireRole(req, 'editor');
    const { id } = Id.parse(req.params);
    const b = MatterBody.parse(req.body);
    const m = (await db.query('SELECT restricted FROM matters WHERE id = $1 AND org_id = $2', [id, u.orgId])).rows[0];
    if (!m) throw notFound('Asunto');
    if (m.restricted && u.role !== 'admin') {
      const member = await db.query('SELECT 1 FROM matter_members WHERE matter_id = $1 AND user_id = $2', [id, u.id]);
      if (!member.rowCount) throw notFound('Asunto');
    }
    await db.query('UPDATE matters SET reference=$3, title=$4, client_name=$5, restricted=$6, ai_excluded=$7, closed=$8 WHERE id=$1 AND org_id=$2',
      [id, u.orgId, b.reference, b.title, b.client_name, b.restricted, b.ai_excluded, b.closed]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'asunto.cambiar', targetType: 'asunto', targetId: id, detail: b, ip: req.ip });
    return { ok: true };
  });

  app.put('/matters/:id/members', async (req) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const { userIds } = z.object({ userIds: z.array(z.string().uuid()).max(500) }).parse(req.body);
    const m = await db.query('SELECT 1 FROM matters WHERE id = $1 AND org_id = $2', [id, u.orgId]);
    if (!m.rowCount) throw notFound('Asunto');
    const valid = (await db.query('SELECT id FROM users WHERE org_id = $1 AND id = ANY($2)', [u.orgId, userIds])).rows.map(r => r.id);
    await db.query('DELETE FROM matter_members WHERE matter_id = $1', [id]);
    for (const uid of valid) await db.query('INSERT INTO matter_members VALUES ($1, $2)', [id, uid]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'asunto.miembros', targetType: 'asunto', targetId: id, detail: { miembros: valid }, ip: req.ip });
    return { ok: true };
  });

  // ---- Usuarios
  app.get('/users', async (req) => {
    const u = requireUser(req);
    const r = await db.query('SELECT id, email, name, role, active, created_at FROM users WHERE org_id = $1 ORDER BY name', [u.orgId]);
    return { users: u.role === 'admin' ? r.rows : r.rows.map(({ id, name }) => ({ id, name })) };
  });

  app.post('/users', async (req, reply) => {
    const u = requireRole(req, 'admin');
    const b = UserBody.parse(req.body);
    if ((await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [b.email])).rowCount) throw new HttpError(409, 'Ya existe un usuario con ese correo');
    const r = await db.query('INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [u.orgId, b.email, b.name, b.role, await hashPassword(b.password)]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'usuario.crear', targetType: 'usuario', targetId: r.rows[0].id, detail: { email: b.email, role: b.role }, ip: req.ip });
    return reply.code(201).send({ id: r.rows[0].id });
  });

  app.patch('/users/:id', async (req) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const b = UserPatch.parse(req.body);
    const target = (await db.query('SELECT role, active FROM users WHERE id = $1 AND org_id = $2', [id, u.orgId])).rows[0];
    if (!target) throw notFound('Usuario');
    const losesAdmin = target.role === 'admin' && ((b.role && b.role !== 'admin') || b.active === false);
    if (losesAdmin) {
      const admins = await db.query("SELECT count(*)::int AS n FROM users WHERE org_id = $1 AND role = 'admin' AND active", [u.orgId]);
      if (admins.rows[0].n <= 1) throw new HttpError(409, 'Debe quedar al menos un administrador');
    }
    if (b.name) await db.query('UPDATE users SET name = $2 WHERE id = $1', [id, b.name]);
    if (b.role) await db.query('UPDATE users SET role = $2 WHERE id = $1', [id, b.role]);
    if (b.active !== undefined) await db.query('UPDATE users SET active = $2 WHERE id = $1', [id, b.active]);
    if (b.password) await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await hashPassword(b.password)]);
    if (b.active === false || b.password) await db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'usuario.cambiar', targetType: 'usuario', targetId: id,
      detail: { ...b, password: b.password ? 'cambiada' : undefined }, ip: req.ip });
    return { ok: true };
  });

  // ---- Auditoría
  app.get('/audit', async (req) => {
    const u = requireRole(req, 'admin');
    const q = z.object({
      before: z.coerce.number().int().optional(),
      action: z.string().max(60).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }).parse(req.query);
    const r = await db.query(
      `SELECT a.id, a.action, a.target_type, a.target_id, a.detail, a.ip, a.created_at, us.name AS user_name
       FROM audit_log a LEFT JOIN users us ON us.id = a.user_id
       WHERE a.org_id = $1 AND ($2::bigint IS NULL OR a.id < $2) AND ($3::text IS NULL OR a.action LIKE $3 || '%')
       ORDER BY a.id DESC LIMIT $4`, [u.orgId, q.before ?? null, q.action ?? null, q.limit]);
    return { entries: r.rows };
  });
};
