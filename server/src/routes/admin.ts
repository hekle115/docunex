import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { audit } from '../audit.js';
import { hashPassword, requireRole, requireUser } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { normalizeNif } from '../classify/fields.js';
import { suggestKeywords } from '../classify/suggest.js';
import { Password } from './auth.js';
import { tx } from '../db.js';
import { SECTOR_IDS } from '../sectors.js';

const Id = z.object({ id: z.string().uuid() });
const OrgPatch = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  ai_mode: z.enum(['rules', 'mixed']).optional(),
  ai_threshold: z.number().min(0).max(1).optional(),
  tax_id: z.string().trim().max(20).optional(),
  sector: z.enum(SECTOR_IDS).optional(),
  labels: z.object({
    matter: z.string().trim().max(40), matters: z.string().trim().max(40),
    client: z.string().trim().max(40), example: z.string().trim().max(40), show: z.boolean(),
  }).partial().optional(),
});
const CabinetBody = z.object({
  name: z.string().trim().min(1).max(80),
  retention_years: z.number().int().min(0).max(100).nullable(), // null = indefinido
  ai_excluded: z.boolean(),
  keywords: z.array(z.string().trim().min(2).max(60)).max(100),
  parent_id: z.string().uuid().nullable().default(null),
});
const MAX_DEPTH = 4;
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
    const values = Object.entries(body).map(([k, v]) => k === 'labels' ? JSON.stringify(v) : v);
    const sets = Object.keys(body).map((k, i) => k === 'labels' ? `labels = $${i + 2}::text::jsonb` : `${k} = $${i + 2}`);
    if (sets.length) await db.query(`UPDATE orgs SET ${sets.join(', ')} WHERE id = $1`, [u.orgId, ...values]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'organizacion.cambiar', detail: body, ip: req.ip });
    return { ok: true };
  });

  // ---- Archivadores
  app.get('/cabinets', async (req) => {
    const u = requireUser(req);
    const r = await db.query(
      `SELECT c.id, c.slug, c.name, c.retention_years, c.ai_excluded, c.keywords, c.position, c.parent_id,
              (SELECT count(*)::int FROM documents d WHERE d.cabinet_id = c.id AND d.deleted_at IS NULL) AS count
       FROM cabinets c WHERE c.org_id = $1 ORDER BY c.position, c.name`, [u.orgId]);
    const inbox = await db.query('SELECT count(*)::int AS n FROM documents WHERE org_id = $1 AND cabinet_id IS NULL AND deleted_at IS NULL', [u.orgId]);
    return { cabinets: r.rows, inbox: inbox.rows[0].n };
  });

  app.post('/cabinets', async (req, reply) => {
    const u = requireRole(req, 'admin');
    const b = CabinetBody.parse(req.body);
    await checkParent(u.orgId, null, b.parent_id);
    let slug = slugify(b.name);
    if ((await db.query('SELECT 1 FROM cabinets WHERE org_id = $1 AND slug = $2', [u.orgId, slug])).rowCount) slug = `${slug}-${Date.now().toString(36)}`;
    const r = await db.query(
      `INSERT INTO cabinets (org_id, slug, name, retention_years, ai_excluded, keywords, parent_id, position)
       VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT coalesce(max(position),0)+1 FROM cabinets WHERE org_id = $1)) RETURNING id`,
      [u.orgId, slug, b.name, b.retention_years, b.ai_excluded, b.keywords, b.parent_id]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'archivador.crear', targetType: 'archivador', targetId: r.rows[0].id, detail: b, ip: req.ip });
    return reply.code(201).send({ id: r.rows[0].id });
  });

  app.patch('/cabinets/:id', async (req) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const b = CabinetBody.parse(req.body);
    await checkParent(u.orgId, id, b.parent_id);
    const r = await db.query('UPDATE cabinets SET name=$3, retention_years=$4, ai_excluded=$5, keywords=$6, parent_id=$7 WHERE id=$1 AND org_id=$2',
      [id, u.orgId, b.name, b.retention_years, b.ai_excluded, b.keywords, b.parent_id]);
    if (!r.rowCount) throw notFound('Archivador');
    // Si cambia el plazo, se recalcula en los documentos que ya están en el archivador.
    await db.query(
      `UPDATE documents SET retain_until = CASE WHEN $3::int IS NULL THEN NULL ELSE (coalesce(doc_date, created_at::date) + make_interval(years => $3::int))::date END
       WHERE cabinet_id = $1 AND org_id = $2 AND deleted_at IS NULL AND retain_until IS DISTINCT FROM
             CASE WHEN $3::int IS NULL THEN NULL ELSE (coalesce(doc_date, created_at::date) + make_interval(years => $3::int))::date END`,
      [id, u.orgId, b.retention_years]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'archivador.cambiar', targetType: 'archivador', targetId: id, detail: b, ip: req.ip });
    return { ok: true };
  });

  // Palabras clave propuestas a partir de los documentos que ya hay en el archivador.
  app.get('/cabinets/:id/suggest', async (req) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const cab = (await db.query('SELECT keywords FROM cabinets WHERE id = $1 AND org_id = $2', [id, u.orgId])).rows[0];
    if (!cab) throw notFound('Archivador');
    const inside = (await db.query(
      `SELECT left(text, 20000) AS t FROM documents WHERE cabinet_id = $1 AND deleted_at IS NULL AND text <> ''
       ORDER BY created_at DESC LIMIT 200`, [id])).rows.map(r => r.t as string);
    // Fuera: el resto de la organización, sin contar sus subcarpetas (comparten vocabulario).
    const outside = (await db.query(
      `WITH RECURSIVE b AS (SELECT id FROM cabinets WHERE id = $2 UNION ALL SELECT c.id FROM cabinets c JOIN b ON c.parent_id = b.id)
       SELECT left(text, 20000) AS t FROM documents
       WHERE org_id = $1 AND deleted_at IS NULL AND text <> '' AND (cabinet_id IS NULL OR cabinet_id NOT IN (SELECT id FROM b))
       ORDER BY created_at DESC LIMIT 1000`, [u.orgId, id])).rows.map(r => r.t as string);
    return { documents: inside.length, suggestions: suggestKeywords(inside, outside, cab.keywords) };
  });

  // Borrar: sus documentos van a otro archivador (o a «Por confirmar») y sus subcarpetas suben un nivel.
  app.delete('/cabinets/:id', async (req) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const { moveTo } = z.object({ moveTo: z.union([z.literal('inbox'), z.string().uuid()]).optional() }).parse(req.query);
    const cab = (await db.query('SELECT id, name, parent_id FROM cabinets WHERE id = $1 AND org_id = $2', [id, u.orgId])).rows[0];
    if (!cab) throw notFound('Archivador');
    const docs = (await db.query('SELECT count(*)::int AS n FROM documents WHERE cabinet_id = $1', [id])).rows[0].n as number;
    if (docs > 0 && !moveTo) throw new HttpError(409, `El archivador tiene ${docs} documento(s): indica adónde moverlos`);
    let target: { id: string; name: string; retention_years: number | null } | null = null;
    if (moveTo && moveTo !== 'inbox') {
      if (moveTo === id) throw badRequest('Elige otro archivador de destino');
      target = (await db.query('SELECT id, name, retention_years FROM cabinets WHERE id = $1 AND org_id = $2', [moveTo, u.orgId])).rows[0];
      if (!target) throw badRequest('Archivador de destino no válido');
    }
    await tx(db, async c => {
      if (docs > 0) {
        const moved = await c.query(
          `UPDATE documents SET cabinet_id = $2, updated_at = now(),
             retain_until = CASE WHEN $3::int IS NULL THEN NULL ELSE (coalesce(doc_date, created_at::date) + make_interval(years => $3::int))::date END
           WHERE cabinet_id = $1 RETURNING id`, [id, target?.id ?? null, target?.retention_years ?? null]);
        for (const d of moved.rows) {
          await c.query('INSERT INTO document_events (document_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)',
            [d.id, u.id, 'cambio', { archivador: target?.name ?? 'Por confirmar', motivo: `Se borró «${cab.name}»` }]);
        }
      }
      // Lo aprendido sigue valiendo para el destino.
      if (target) await c.query('UPDATE learned_rules SET cabinet_id = $2 WHERE cabinet_id = $1', [id, target.id]);
      else await c.query('DELETE FROM learned_rules WHERE cabinet_id = $1', [id]);
      await c.query('UPDATE cabinets SET parent_id = $2 WHERE parent_id = $1', [id, cab.parent_id]);
      await c.query('DELETE FROM cabinets WHERE id = $1', [id]);
      await audit(c, { orgId: u.orgId, userId: u.id, action: 'archivador.borrar', targetType: 'archivador', targetId: id,
        detail: { nombre: cab.name, documentos: docs, destino: docs ? target?.name ?? 'Por confirmar' : undefined }, ip: req.ip });
    });
    return { ok: true, moved: docs };
  });

  /** Comprueba que el archivador padre existe, que no crea un ciclo y que no se pasa de profundidad. */
  async function checkParent(orgId: string, self: string | null, parent: string | null) {
    if (!parent) return;
    if (parent === self) throw badRequest('Un archivador no puede estar dentro de sí mismo');
    const rows = (await db.query('SELECT id, parent_id FROM cabinets WHERE org_id = $1', [orgId])).rows as Array<{ id: string; parent_id: string | null }>;
    const byId = new Map(rows.map(r => [r.id, r.parent_id]));
    if (!byId.has(parent)) throw badRequest('Archivador padre no válido');
    let depth = 1;
    for (let p: string | null | undefined = parent; p; p = byId.get(p)) {
      if (p === self) throw badRequest('No puedes meter un archivador dentro de una de sus subcarpetas');
      if (++depth > MAX_DEPTH) throw badRequest(`Como mucho ${MAX_DEPTH} niveles de subcarpetas`);
    }
    // La rama que cuelga del archivador movido también cuenta.
    if (self) {
      const below = (id: string): number => Math.max(0, ...rows.filter(r => r.parent_id === id).map(r => 1 + below(r.id)));
      if (depth + below(self) > MAX_DEPTH) throw badRequest(`Como mucho ${MAX_DEPTH} niveles de subcarpetas`);
    }
  }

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

  // Solo se borran expedientes sin documentos; los de la papelera se quedan sin expediente.
  app.delete('/matters/:id', async (req) => {
    const u = requireRole(req, 'editor');
    const { id } = Id.parse(req.params);
    const m = (await db.query('SELECT reference, restricted FROM matters WHERE id = $1 AND org_id = $2', [id, u.orgId])).rows[0];
    if (!m) throw notFound('Asunto');
    if (m.restricted && u.role !== 'admin') {
      const member = await db.query('SELECT 1 FROM matter_members WHERE matter_id = $1 AND user_id = $2', [id, u.id]);
      if (!member.rowCount) throw notFound('Asunto');
    }
    const used = await db.query('SELECT 1 FROM documents WHERE matter_id = $1 AND deleted_at IS NULL LIMIT 1', [id]);
    if (used.rowCount) throw new HttpError(409, 'Tiene documentos: quítalos o ciérralo en lugar de borrarlo');
    await db.query('DELETE FROM matters WHERE id = $1', [id]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'asunto.borrar', targetType: 'asunto', targetId: id, detail: { reference: m.reference }, ip: req.ip });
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
