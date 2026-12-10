import { createHash } from 'node:crypto';
import type { Db } from './db.js';
import { tx } from './db.js';
import { audit } from './audit.js';
import type { Storage } from './storage.js';
import type { AiClassifier } from './classify/ai.js';
import type { OcrEngine } from './ocr.js';
import { extractFields, guessIssuer, normalizeNif } from './classify/fields.js';
import { maskPII } from './classify/mask.js';
import { classifyByRules, type CabinetRule, type MatterRule } from './classify/rules.js';
import { extractText, sniffMime } from './extract.js';
import { FIELDS_VERSION } from './refresh.js';

export interface IngestDeps {
  db: Db;
  storage: Storage;
  ai: AiClassifier | null;
  ocr: OcrEngine | null;
  aiMaxChars: number;
}
export interface IngestInput {
  orgId: string;
  userId: string | null;
  filename: string;
  mime: string;
  data: Buffer;
  source: 'upload' | 'carpeta' | 'correo';
  ip?: string;
  /** Archivar directamente aquí (subida dentro de una carpeta, o subcarpeta de la carpeta caliente). */
  cabinetId?: string | null;
}
export type IngestResult =
  | { status: 'created'; id: string; cabinetId: string | null; confidence: number; classifiedBy: 'rules' | 'ai' | 'manual' }
  | { status: 'duplicate'; id: string };

export function titleFromFilename(filename: string): string {
  const base = filename.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').trim();
  return base.slice(0, 200) || 'Documento sin título';
}

/** Lo que hace falta para clasificar con reglas: la organización, sus archivadores, asuntos abiertos y lo aprendido. */
export async function ruleContext(db: Db, orgId: string) {
  const org: { name: string; ai_mode: string; ai_threshold: number; tax_id: string | null } =
    (await db.query('SELECT name, ai_mode, ai_threshold, tax_id FROM orgs WHERE id = $1', [orgId])).rows[0];
  const cabinets: (CabinetRule & { retention_years: number | null })[] = (await db.query(
    'SELECT id, slug, name, keywords, ai_excluded, retention_years, parent_id FROM cabinets WHERE org_id = $1 ORDER BY position', [orgId])).rows;
  const matters: MatterRule[] = (await db.query(
    'SELECT id, reference, client_name, ai_excluded FROM matters WHERE org_id = $1 AND NOT closed', [orgId])).rows;
  const learned = new Map<string, string>((await db.query(
    "SELECT value, cabinet_id FROM learned_rules WHERE org_id = $1 AND kind = 'nif'", [orgId])).rows.map(r => [r.value, r.cabinet_id]));
  return { org, cabinets, matters, learned };
}

export async function ingestFile(deps: IngestDeps, input: IngestInput): Promise<IngestResult> {
  const { db } = deps;
  const sha256 = createHash('sha256').update(input.data).digest('hex');
  const dup = await db.query('SELECT id FROM documents WHERE org_id = $1 AND sha256 = $2 AND deleted_at IS NULL', [input.orgId, sha256]);
  if (dup.rowCount) return { status: 'duplicate', id: dup.rows[0].id };

  const mime = sniffMime(input.data, input.mime, input.filename);
  const text = await extractText(input.data, mime, input.filename, { ocr: deps.ocr });
  const fields = extractFields(text);

  const { org, cabinets, matters, learned } = await ruleContext(db, input.orgId);

  const ownNif = normalizeNif(org.tax_id ?? '');
  const issuerNifs = (fields.nif ?? []).filter(n => n !== ownNif);
  if (!fields.emisor) { const name = guessIssuer(text, { nifs: issuerNifs, ownName: org.name }); if (name) fields.emisor = name; }
  const rules = classifyByRules({ text, filename: input.filename, fields: { ...fields, nif: issuerNifs }, cabinets, matters, learned });
  let cabinetId = rules.cabinetId;
  let confidence = rules.confidence;
  let classifiedBy: 'rules' | 'ai' | 'manual' = 'rules';
  const forced = input.cabinetId ? cabinets.find(c => c.id === input.cabinetId) : undefined;
  if (input.cabinetId && !forced) throw new Error('Archivador no válido');
  let title = titleFromFilename(input.filename);
  let reason = rules.reason;
  let docDate = fields.fecha ?? null;
  const classification: Record<string, unknown> = { reglas: { cabinetId: rules.cabinetId, confianza: rules.confidence, motivo: rules.reason } };

  if (forced) {
    cabinetId = forced.id; confidence = 1; classifiedBy = 'manual';
    reason = `Archivado directamente en «${forced.name}»`;
  }
  const wantsAi = !forced && org.ai_mode === 'mixed' && deps.ai && confidence < org.ai_threshold;
  if (wantsAi && rules.sensitive) {
    classification.ia = 'no enviado: posible archivador o asunto excluido';
  } else if (wantsAi && text.length < 50) {
    classification.ia = 'no enviado: sin texto suficiente';
  } else if (wantsAi) {
    const masked = maskPII(text.slice(0, deps.aiMaxChars), matters.map(m => m.client_name));
    const allowed = cabinets.filter(c => !c.ai_excluded);
    try {
      const ans = await deps.ai!.classify(masked.text, allowed.map(c => ({ slug: c.slug, name: c.name })));
      await audit(db, {
        orgId: input.orgId, userId: input.userId, action: 'ia.envio', targetType: 'archivo', targetId: sha256.slice(0, 16), ip: input.ip,
        detail: { archivo: input.filename, modelo: deps.ai!.model, caracteres: masked.text.length, ocultados: masked.counts },
      });
      const cab = ans && allowed.find(c => c.slug === ans.cabinet);
      if (ans && cab && ans.confidence > confidence) {
        cabinetId = cab.id;
        confidence = Math.round(Math.min(1, Math.max(0, ans.confidence)) * 100) / 100;
        classifiedBy = 'ai';
        reason = ans.reason;
        if (ans.title.trim()) title = ans.title.trim().slice(0, 200);
        if (!docDate && /^\d{4}-\d{2}-\d{2}$/.test(ans.fecha)) docDate = ans.fecha;
        if (!fields.importe && ans.importe > 0) fields.importe = ans.importe;
      }
      classification.ia = ans ? { archivador: ans.cabinet, confianza: ans.confidence, motivo: ans.reason } : 'sin respuesta';
    } catch (e) {
      classification.ia = 'error';
      await audit(db, { orgId: input.orgId, userId: input.userId, action: 'ia.error', detail: { archivo: input.filename, error: String((e as Error).message).slice(0, 300) } });
    }
  }

  // Por debajo del umbral, a la bandeja «Por confirmar» con la sugerencia guardada.
  const suggested = cabinetId;
  if (confidence < org.ai_threshold) cabinetId = null;
  classification.sugerido = suggested;
  classification.motivo = reason;
  if (docDate) fields.fecha = docDate;

  const retention = cabinets.find(c => c.id === cabinetId)?.retention_years;
  const storageKey = await deps.storage.put(input.orgId, input.data);

  const id = await tx(db, async c => {
    const doc = await c.query(
      `INSERT INTO documents (org_id, cabinet_id, matter_id, title, fields, confidence, classification, classified_by, source,
                              sha256, text, doc_date, retain_until, created_by, fields_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,
               CASE WHEN $13::int IS NULL THEN NULL ELSE (coalesce($12::date, current_date) + make_interval(years => $13::int))::date END, $14, ${FIELDS_VERSION})
       RETURNING id`,
      [input.orgId, cabinetId, rules.matterId, title, fields, confidence, classification, classifiedBy, input.source,
       sha256, text, docDate, retention ?? null, input.userId]);
    const docId: string = doc.rows[0].id;
    await c.query(
      `INSERT INTO document_versions (document_id, version, filename, mime, size_bytes, storage_key, sha256, created_by)
       VALUES ($1, 1, $2, $3, $4, $5, $6, $7)`,
      [docId, input.filename.slice(0, 255), mime, input.data.length, storageKey, sha256, input.userId]);
    await c.query('INSERT INTO document_events (document_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)',
      [docId, input.userId, 'creado', { origen: input.source, archivo: input.filename, clasificado: classifiedBy, confianza: confidence, motivo: reason }]);
    // Al elegir la carpeta a mano, se aprende el emisor igual que al corregir.
    if (forced) {
      for (const nif of issuerNifs) {
        await c.query(
          `INSERT INTO learned_rules (org_id, kind, value, cabinet_id) VALUES ($1, 'nif', $2, $3)
           ON CONFLICT (org_id, kind, value) DO UPDATE SET
             hits = CASE WHEN learned_rules.cabinet_id = EXCLUDED.cabinet_id THEN learned_rules.hits + 1 ELSE 1 END,
             cabinet_id = EXCLUDED.cabinet_id, updated_at = now()`, [input.orgId, nif, forced.id]);
      }
    }
    await audit(c, { orgId: input.orgId, userId: input.userId, action: 'documento.crear', targetType: 'documento', targetId: docId, ip: input.ip, detail: { archivo: input.filename } });
    return docId;
  });
  return { status: 'created', id, cabinetId, confidence, classifiedBy };
}
