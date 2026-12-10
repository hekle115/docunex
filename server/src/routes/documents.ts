import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { tx } from '../db.js';
import { audit } from '../audit.js';
import { requireRole, requireUser, type SessionUser } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { ingestFile, ruleContext } from '../ingest.js';
import { classifyByRules } from '../classify/rules.js';
import { extractText, sniffMime } from '../extract.js';
import { extractFields, normalizeNif } from '../classify/fields.js';
import { FIELDS_VERSION } from '../refresh.js';

/** Un documento es visible si no está en un asunto restringido, o el usuario es admin o miembro. */
const VISIBLE = `d.org_id = $1 AND d.deleted_at IS NULL AND (
  d.matter_id IS NULL OR $2 OR NOT EXISTS (SELECT 1 FROM matters m WHERE m.id = d.matter_id AND m.restricted)
  OR EXISTS (SELECT 1 FROM matter_members mm WHERE mm.matter_id = d.matter_id AND mm.user_id = $3))`;
const vis = (u: SessionUser) => [u.orgId, u.role === 'admin', u.id];

const Id = z.object({ id: z.string().uuid() });

const ACC = 'áàäâéèëêíìïîóòöôúùüûñç', PLAIN = 'aaaaeeeeiiiioooouuuunc';
/** Igual que docuord_unaccent en SQL, carácter a carácter, para que las posiciones coincidan con el original. */
export function unaccent(s: string): string {
  let out = '';
  for (let k = 0; k < s.length; k++) {
    const low = s[k].toLowerCase();
    const ch = low.length === 1 ? low : s[k];
    const i = ACC.indexOf(ch);
    out += i >= 0 ? PLAIN[i] : ch;
  }
  return out;
}

/** Fragmento del texto original alrededor de la primera coincidencia, con las palabras buscadas entre «». */
export function makeSnippet(text: string, query: string): string | null {
  const flat = text.replace(/\s+/g, ' ');
  const norm = unaccent(flat);
  const stems = unaccent(query).split(/[^a-z0-9ñ]+/).filter(w => w.length >= 3).map(w => w.slice(0, Math.max(3, w.length - 2)));
  if (!stems.length) return null;
  const re = new RegExp(`(?<![a-z0-9])(${stems.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[a-z0-9]*`, 'g');
  const first = re.exec(norm);
  if (!first) return null;
  const start = Math.max(0, flat.lastIndexOf(' ', Math.max(0, first.index - 60)) + 1);
  const end = Math.min(flat.length, first.index + 120);
  re.lastIndex = start;
  let out = '', pos = start, m: RegExpExecArray | null;
  while ((m = re.exec(norm)) && m.index < end) {
    out += flat.slice(pos, m.index) + '«' + flat.slice(m.index, m.index + m[0].length) + '»';
    pos = m.index + m[0].length;
  }
  out += flat.slice(pos, end);
  return (start > 0 ? '…' : '') + out.trim() + (end < flat.length ? '…' : '');
}
const ListQuery = z.object({
  cabinet: z.union([z.literal('inbox'), z.string().uuid()]).optional(),
  matter: z.string().uuid().optional(),
  status: z.enum(['borrador', 'revision', 'aprobado', 'rechazado']).optional(),
  q: z.string().trim().max(200).optional(),
  expired: z.coerce.boolean().optional(),
  // Fecha del documento (o de entrada si no se leyó), importe y emisor (nombre o NIF).
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  min: z.coerce.number().min(0).optional(),
  max: z.coerce.number().min(0).optional(),
  issuer: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const Patch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  cabinetId: z.string().uuid().nullable().optional(),
  matterId: z.string().uuid().nullable().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});
const StatusBody = z.object({
  status: z.enum(['borrador', 'revision', 'aprobado', 'rechazado']),
  comment: z.string().trim().max(1000).default(''),
});
const TRANSITIONS: Record<string, string[]> = {
  borrador: ['revision'],
  revision: ['aprobado', 'rechazado', 'borrador'],
  rechazado: ['borrador'],
  aprobado: ['revision'],
};

export const documentRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db } = deps;

  async function getVisible(u: SessionUser, id: string) {
    const r = await db.query(`SELECT d.* FROM documents d WHERE d.id = $4 AND ${VISIBLE}`, [...vis(u), id]);
    if (!r.rowCount) throw notFound('Documento');
    return r.rows[0];
  }

  async function checkMatter(u: SessionUser, matterId: string | null | undefined) {
    if (!matterId) return;
    const r = await db.query(
      `SELECT 1 FROM matters m WHERE m.id = $4 AND m.org_id = $1 AND (NOT m.restricted OR $2
         OR EXISTS (SELECT 1 FROM matter_members mm WHERE mm.matter_id = m.id AND mm.user_id = $3))`, [...vis(u), matterId]);
    if (!r.rowCount) throw badRequest('Asunto no válido');
  }

  app.get('/documents', async (req) => {
    const u = requireUser(req);
    const q = ListQuery.parse(req.query);
    const params: unknown[] = vis(u);
    const where = [VISIBLE];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (q.cabinet === 'inbox') where.push('d.cabinet_id IS NULL');
    // Un archivador muestra también lo que hay en sus subcarpetas.
    else if (q.cabinet) add(`d.cabinet_id IN (WITH RECURSIVE t AS (SELECT id FROM cabinets WHERE id = ?
      UNION ALL SELECT c.id FROM cabinets c JOIN t ON c.parent_id = t.id) SELECT id FROM t)`, q.cabinet);
    if (q.matter) add('d.matter_id = ?', q.matter);
    if (q.status) add('d.status = ?', q.status);
    if (q.expired) where.push('d.retain_until IS NOT NULL AND d.retain_until < current_date');
    const day = 'coalesce(d.doc_date, d.created_at::date)';
    if (q.from) add(`${day} >= ?::date`, q.from);
    if (q.to) add(`${day} <= ?::date`, q.to);
    const amount = "(CASE WHEN jsonb_typeof(d.fields->'importe') = 'number' THEN (d.fields->>'importe')::numeric END)";
    if (q.min !== undefined) add(`${amount} >= ?::numeric`, q.min);
    if (q.max !== undefined) add(`${amount} <= ?::numeric`, q.max);
    if (q.issuer) {
      const nif = normalizeNif(q.issuer.replace(/[\s.]/g, ''));
      const name = q.issuer.replace(/[\\%_]/g, m => '\\' + m);
      params.push(name, nif);
      const [pn, pf] = [`$${params.length - 1}`, `$${params.length}`];
      where.push(`(docuord_unaccent(coalesce(d.fields->>'emisor', '')) ILIKE '%' || docuord_unaccent(${pn}) || '%'
        OR coalesce(d.fields->'nif', '[]'::jsonb) @> jsonb_build_array(${pf}::text))`);
    }
    let rank = 'NULL::real';
    let snippet = 'NULL';
    if (q.q) {
      params.push(q.q);
      const p = `$${params.length}`;
      const tsq = `websearch_to_tsquery('spanish', docuord_unaccent(${p}))`;
      snippet = 'left(d.text, 20000)';
      where.push(`(d.tsv @@ ${tsq} OR docuord_unaccent(d.title) LIKE '%' || docuord_unaccent(${p}) || '%')`);
      rank = `ts_rank(d.tsv, ${tsq})`;
    }
    const cond = where.join(' AND ');
    const total = (await db.query(`SELECT count(*)::int AS n FROM documents d WHERE ${cond}`, params)).rows[0].n;
    params.push(q.limit, q.offset);
    const r = await db.query(
      `SELECT d.id, d.title, d.status, d.cabinet_id, d.matter_id, d.fields, d.confidence, d.classified_by, d.source,
              d.doc_date, d.retain_until, d.created_at, d.updated_at, d.classification->>'sugerido' AS suggested_cabinet_id,
              v.filename, v.mime, v.size_bytes, ${snippet} AS snippet
       FROM documents d JOIN document_versions v ON v.document_id = d.id AND v.version = d.current_version
       WHERE ${cond} ORDER BY ${rank} DESC NULLS LAST, d.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const docs = r.rows.map(row => ({ ...row, snippet: q.q && row.snippet ? makeSnippet(row.snippet, q.q) : null }));
    return { total, documents: docs };
  });

  app.post('/documents', async (req, reply) => {
    const u = requireRole(req, 'editor');
    // ?cabinet=<id>: se suben dentro de esa carpeta, sin clasificar.
    const { cabinet } = z.object({ cabinet: z.string().uuid().optional() }).parse(req.query);
    if (cabinet && !(await db.query('SELECT 1 FROM cabinets WHERE id = $1 AND org_id = $2', [cabinet, u.orgId])).rowCount) throw badRequest('Archivador no válido');
    const results = [];
    for await (const part of req.files()) {
      const data = await part.toBuffer();
      if (!data.length) continue;
      try {
        const res = await ingestFile(
          { db, storage: deps.storage, ai: deps.ai, ocr: deps.ocr, aiMaxChars: deps.aiMaxChars },
          { orgId: u.orgId, userId: u.id, filename: part.filename || 'documento', mime: part.mimetype, data, source: 'upload', ip: req.ip, cabinetId: cabinet ?? null });
        results.push({ filename: part.filename, ...res });
      } catch (e) {
        if ((e as { code?: string }).code === '23505') results.push({ filename: part.filename, status: 'duplicate' });
        else throw e;
      }
    }
    if (!results.length) throw badRequest('No se ha recibido ningún archivo');
    return reply.code(201).send({ results });
  });

  // Mover varios documentos a la vez (o devolverlos a «Por confirmar»).
  app.post('/documents/move', async (req) => {
    const u = requireRole(req, 'editor');
    const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(1000), cabinetId: z.string().uuid().nullable() }).parse(req.body);
    let cabinet: { id: string; name: string; retention_years: number | null } | undefined;
    if (b.cabinetId) {
      cabinet = (await db.query('SELECT id, name, retention_years FROM cabinets WHERE id = $1 AND org_id = $2', [b.cabinetId, u.orgId])).rows[0];
      if (!cabinet) throw badRequest('Archivador no válido');
    }
    const docs = (await db.query(`SELECT d.id, d.cabinet_id, d.fields FROM documents d WHERE d.id = ANY($4::uuid[]) AND ${VISIBLE}`, [...vis(u), b.ids])).rows;
    const own = normalizeNif((await db.query('SELECT tax_id FROM orgs WHERE id = $1', [u.orgId])).rows[0].tax_id);
    let moved = 0;
    await tx(db, async c => {
      for (const d of docs) {
        if (d.cabinet_id === (b.cabinetId ?? null)) continue;
        await c.query(
          `UPDATE documents SET cabinet_id = $2, classified_by = 'manual', confidence = 1, updated_at = now(),
             retain_until = CASE WHEN $3::int IS NULL THEN NULL ELSE (coalesce(doc_date, created_at::date) + make_interval(years => $3::int))::date END
           WHERE id = $1`, [d.id, b.cabinetId, cabinet?.retention_years ?? null]);
        await c.query('INSERT INTO document_events (document_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)',
          [d.id, u.id, 'cambio', { archivador: cabinet?.name ?? 'Por confirmar' }]);
        if (cabinet) {
          for (const nif of ((d.fields?.nif ?? []) as string[]).filter(n => n !== own)) {
            await c.query(
              `INSERT INTO learned_rules (org_id, kind, value, cabinet_id) VALUES ($1, 'nif', $2, $3)
               ON CONFLICT (org_id, kind, value) DO UPDATE SET
                 hits = CASE WHEN learned_rules.cabinet_id = EXCLUDED.cabinet_id THEN learned_rules.hits + 1 ELSE 1 END,
                 cabinet_id = EXCLUDED.cabinet_id, updated_at = now()`, [u.orgId, nif, cabinet.id]);
          }
        }
        moved++;
      }
      if (moved) await audit(c, { orgId: u.orgId, userId: u.id, action: 'documento.mover', targetType: 'archivador', targetId: cabinet?.id,
        detail: { documentos: moved, destino: cabinet?.name ?? 'Por confirmar' }, ip: req.ip });
    });
    return { moved };
  });

  // Volver a clasificar lo que espera en «Por confirmar» con las palabras clave y lo aprendido de ahora.
  app.post('/documents/reclassify', async (req) => {
    const u = requireRole(req, 'editor');
    const { org, cabinets, matters, learned } = await ruleContext(db, u.orgId);
    const own = normalizeNif(org.tax_id ?? '');
    const docs = (await db.query(
      `SELECT d.id, d.text, d.fields, d.matter_id, d.doc_date, d.classification,
              (SELECT v.filename FROM document_versions v WHERE v.document_id = d.id ORDER BY v.version DESC LIMIT 1) AS filename
       FROM documents d WHERE d.cabinet_id IS NULL AND ${VISIBLE} LIMIT 5000`, vis(u))).rows;
    let filed = 0;
    await tx(db, async c => {
      for (const d of docs) {
        const fields = d.fields ?? {};
        const r = classifyByRules({ text: d.text ?? '', filename: d.filename ?? '', fields: { ...fields, nif: ((fields.nif ?? []) as string[]).filter(n => n !== own) },
          cabinets, matters, learned });
        const cab = r.confidence >= org.ai_threshold ? cabinets.find(x => x.id === r.cabinetId) : undefined;
        const classification = { ...(d.classification ?? {}), reglas: { cabinetId: r.cabinetId, confianza: r.confidence, motivo: r.reason },
          sugerido: r.cabinetId ?? d.classification?.sugerido ?? null, motivo: r.reason };
        if (!r.cabinetId) { classification.sugerido = d.classification?.sugerido ?? null; classification.motivo = d.classification?.motivo ?? r.reason; }
        await c.query(
          `UPDATE documents SET classification = $2, confidence = CASE WHEN $3::text IS NULL THEN confidence ELSE $4 END,
             matter_id = coalesce(matter_id, $5), cabinet_id = $6, classified_by = CASE WHEN $6::uuid IS NULL THEN classified_by ELSE 'rules' END,
             retain_until = CASE WHEN $7::int IS NULL THEN retain_until ELSE (coalesce(doc_date, created_at::date) + make_interval(years => $7::int))::date END,
             updated_at = CASE WHEN $6::uuid IS NULL THEN updated_at ELSE now() END
           WHERE id = $1`,
          [d.id, classification, r.cabinetId, r.confidence, r.matterId, cab?.id ?? null, cab?.retention_years ?? null]);
        if (cab) {
          await c.query('INSERT INTO document_events (document_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)',
            [d.id, u.id, 'cambio', { archivador: cab.name, motivo: `Reclasificado: ${r.reason}` }]);
          filed++;
        }
      }
      await audit(c, { orgId: u.orgId, userId: u.id, action: 'documento.reclasificar', detail: { revisados: docs.length, archivados: filed }, ip: req.ip });
    });
    return { checked: docs.length, filed };
  });

  app.get('/documents/:id', async (req) => {
    const u = requireUser(req);
    const { id } = Id.parse(req.params);
    const d = await getVisible(u, id);
    const versions = await db.query(
      `SELECT v.version, v.filename, v.mime, v.size_bytes, v.created_at, us.name AS user_name
       FROM document_versions v LEFT JOIN users us ON us.id = v.created_by WHERE v.document_id = $1 ORDER BY v.version DESC`, [id]);
    const events = await db.query(
      `SELECT e.kind, e.detail, e.created_at, us.name AS user_name
       FROM document_events e LEFT JOIN users us ON us.id = e.user_id WHERE e.document_id = $1 ORDER BY e.id DESC`, [id]);
    await audit(db, { orgId: u.orgId, userId: u.id, action: 'documento.abrir', targetType: 'documento', targetId: id, ip: req.ip });
    const { tsv: _t, text, ...doc } = d;
    return { document: { ...doc, text_excerpt: text.slice(0, 3000), has_text: text.length > 0 }, versions: versions.rows, events: events.rows };
  });

  app.patch('/documents/:id', async (req) => {
    const u = requireRole(req, 'editor');
    const { id } = Id.parse(req.params);
    const b = Patch.parse(req.body);
    const d = await getVisible(u, id);
    await checkMatter(u, b.matterId);
    let cabinet: { id: string; name: string; retention_years: number | null } | undefined;
    if (b.cabinetId) {
      cabinet = (await db.query('SELECT id, name, retention_years FROM cabinets WHERE id = $1 AND org_id = $2', [b.cabinetId, u.orgId])).rows[0];
      if (!cabinet) throw badRequest('Archivador no válido');
    }
    const changes: Record<string, unknown> = {};
    await tx(db, async c => {
      if (b.title !== undefined && b.title !== d.title) {
        await c.query('UPDATE documents SET title = $2 WHERE id = $1', [id, b.title]);
        changes.titulo = b.title;
      }
      if (b.matterId !== undefined && b.matterId !== d.matter_id) {
        await c.query('UPDATE documents SET matter_id = $2 WHERE id = $1', [id, b.matterId]);
        changes.asunto = b.matterId;
      }
      if (b.fields) {
        const fields = { ...d.fields, ...b.fields };
        const fecha = typeof fields.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fields.fecha) ? fields.fecha : null;
        await c.query('UPDATE documents SET fields = $2, doc_date = $3::date WHERE id = $1', [id, fields, fecha]);
        changes.campos = b.fields;
      }
      if (b.cabinetId !== undefined && b.cabinetId !== d.cabinet_id) {
        await c.query(
          `UPDATE documents SET cabinet_id = $2, classified_by = 'manual', confidence = 1,
             retain_until = CASE WHEN $3::int IS NULL THEN NULL ELSE (coalesce(doc_date, created_at::date) + make_interval(years => $3::int))::date END
           WHERE id = $1`, [id, b.cabinetId, cabinet?.retention_years ?? null]);
        changes.archivador = cabinet?.name ?? 'Por confirmar';
        // Aprender: los NIF emisores de este documento llevarán a este archivador.
        if (cabinet) {
          const own = normalizeNif((await c.query('SELECT tax_id FROM orgs WHERE id = $1', [u.orgId])).rows[0].tax_id);
          for (const nif of ((d.fields.nif ?? []) as string[]).filter(n => n !== own)) {
            await c.query(
              `INSERT INTO learned_rules (org_id, kind, value, cabinet_id) VALUES ($1, 'nif', $2, $3)
               ON CONFLICT (org_id, kind, value) DO UPDATE SET
                 hits = CASE WHEN learned_rules.cabinet_id = EXCLUDED.cabinet_id THEN learned_rules.hits + 1 ELSE 1 END,
                 cabinet_id = EXCLUDED.cabinet_id, updated_at = now()`, [u.orgId, nif, cabinet.id]);
          }
        }
      }
      if (Object.keys(changes).length) {
        await c.query('UPDATE documents SET updated_at = now() WHERE id = $1', [id]);
        await c.query('INSERT INTO document_events (document_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)', [id, u.id, 'cambio', changes]);
        await audit(c, { orgId: u.orgId, userId: u.id, action: 'documento.cambiar', targetType: 'documento', targetId: id, detail: changes, ip: req.ip });
      }
    });
    return { ok: true };
  });

  app.post('/documents/:id/status', async (req) => {
    const u = requireRole(req, 'editor');
    const { id } = Id.parse(req.params);
    const b = StatusBody.parse(req.body);
    const d = await getVisible(u, id);
    if (!TRANSITIONS[d.status]?.includes(b.status)) throw new HttpError(409, `No se puede pasar de «${d.status}» a «${b.status}»`);
    if (d.status === 'aprobado' && u.role !== 'admin') throw new HttpError(403, 'Solo un administrador puede reabrir un documento aprobado');
    if (b.status === 'rechazado' && !b.comment) throw badRequest('Indica el motivo del rechazo');
    if (!d.cabinet_id && b.status !== 'borrador') throw new HttpError(409, 'Archiva el documento antes de enviarlo a revisión');
    await tx(db, async c => {
      await c.query('UPDATE documents SET status = $2, updated_at = now() WHERE id = $1', [id, b.status]);
      await c.query('INSERT INTO document_events (document_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)',
        [id, u.id, 'estado', { de: d.status, a: b.status, comentario: b.comment }]);
      await audit(c, { orgId: u.orgId, userId: u.id, action: 'documento.estado', targetType: 'documento', targetId: id, detail: { de: d.status, a: b.status }, ip: req.ip });
    });
    return { ok: true };
  });

  app.post('/documents/:id/versions', async (req, reply) => {
    const u = requireRole(req, 'editor');
    const { id } = Id.parse(req.params);
    const d = await getVisible(u, id);
    const part = await req.file();
    if (!part) throw badRequest('No se ha recibido ningún archivo');
    const data = await part.toBuffer();
    const mime = sniffMime(data, part.mimetype, part.filename);
    const sha256 = createHash('sha256').update(data).digest('hex');
    const text = await extractText(data, mime, part.filename, { ocr: deps.ocr });
    const key = await deps.storage.put(u.orgId, data);
    const version = d.current_version + 1;
    await tx(db, async c => {
      await c.query(
        `INSERT INTO document_versions (document_id, version, filename, mime, size_bytes, storage_key, sha256, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, version, part.filename.slice(0, 255), mime, data.length, key, sha256, u.id]);
      await c.query(
        `UPDATE documents SET current_version = $2, sha256 = $3, text = $4, fields = fields || $5::jsonb, fields_version = ${FIELDS_VERSION},
           status = CASE WHEN status = 'aprobado' THEN 'revision' ELSE status END, updated_at = now() WHERE id = $1`,
        [id, version, sha256, text, extractFields(text)]);
      await c.query('INSERT INTO document_events (document_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)',
        [id, u.id, 'version', { version, archivo: part.filename }]);
      await audit(c, { orgId: u.orgId, userId: u.id, action: 'documento.version', targetType: 'documento', targetId: id, detail: { version }, ip: req.ip });
    }).catch(e => {
      if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Ese archivo ya existe como otro documento');
      throw e;
    });
    return reply.code(201).send({ version });
  });

  app.get('/documents/:id/file', async (req, reply) => {
    const u = requireUser(req);
    const { id } = Id.parse(req.params);
    const q = z.object({ version: z.coerce.number().int().optional(), download: z.coerce.boolean().optional() }).parse(req.query);
    const d = await getVisible(u, id);
    const v = (await db.query('SELECT * FROM document_versions WHERE document_id = $1 AND version = $2', [id, q.version ?? d.current_version])).rows[0];
    if (!v) throw notFound('Versión');
    const data = await deps.storage.get(v.storage_key);
    await audit(db, { orgId: u.orgId, userId: u.id, action: q.download ? 'documento.descargar' : 'documento.ver',
      targetType: 'documento', targetId: id, detail: { version: v.version }, ip: req.ip });
    const safeName = encodeURIComponent(v.filename);
    // Solo se muestran en línea los tipos seguros; el resto se descarga.
    const inlineOk = ['application/pdf', 'image/jpeg', 'image/png', 'text/plain'].includes(v.mime);
    reply
      .header('Content-Type', v.mime === 'text/plain' ? 'text/plain; charset=utf-8' : v.mime)
      .header('Content-Disposition', `${q.download || !inlineOk ? 'attachment' : 'inline'}; filename*=UTF-8''${safeName}`)
      .header('Cache-Control', 'private, no-store');
    // El visor de PDF del navegador no funciona dentro de un «sandbox»; para el resto, sí.
    if (v.mime !== 'application/pdf') reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    return reply.send(data);
  });

  app.delete('/documents/:id', async (req: FastifyRequest) => {
    const u = requireRole(req, 'admin');
    const { id } = Id.parse(req.params);
    const b = z.object({ reason: z.string().trim().min(3).max(500), force: z.boolean().default(false) }).parse(req.body ?? {});
    const d = await getVisible(u, id);
    const retained = d.retain_until && new Date(d.retain_until) > new Date();
    if (retained && !b.force) throw new HttpError(409, `Debe conservarse hasta el ${new Date(d.retain_until).toISOString().slice(0, 10).split('-').reverse().join('/')}. Si aun así quieres borrarlo, pulsa «Borrar igualmente».`);
    await tx(db, async c => {
      await c.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [id]);
      await audit(c, { orgId: u.orgId, userId: u.id, action: 'documento.borrar', targetType: 'documento', targetId: id,
        detail: { titulo: d.title, motivo: b.reason, antes_de_plazo: !!retained }, ip: req.ip });
    });
    return { ok: true };
  });
};
