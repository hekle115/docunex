import type { Queryable } from './db.js';

export interface AuditEntry {
  orgId: string;
  userId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, unknown>;
  ip?: string;
}

export async function audit(q: Queryable, e: AuditEntry): Promise<void> {
  await q.query(
    'INSERT INTO audit_log (org_id, user_id, action, target_type, target_id, detail, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [e.orgId, e.userId ?? null, e.action, e.targetType ?? null, e.targetId ?? null, e.detail ?? {}, e.ip ?? null],
  );
}
