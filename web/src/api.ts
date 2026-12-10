export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function handle<T>(res: Response): Promise<T> {
  const isJson = res.headers.get('content-type')?.includes('json');
  const body = isJson ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = isJson ? [body.error, ...(body.issues ?? [])].filter(Boolean).join(' · ') : `Error ${res.status}`;
    throw new ApiError(res.status, msg);
  }
  return body as T;
}

export const api = {
  get: <T>(url: string) => fetch(url, { credentials: 'same-origin' }).then(r => handle<T>(r)),
  send: <T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
    fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'X-DocuOrd': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(r => handle<T>(r)),
  upload: <T>(url: string, files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append('file', f, f.name));
    return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'X-DocuOrd': '1' }, body: form }).then(r => handle<T>(r));
  },
};

export type Role = 'admin' | 'editor' | 'lector';
export type Status = 'borrador' | 'revision' | 'aprobado' | 'rechazado';
export interface User { id: string; orgId: string; email: string; name: string; role: Role }
export interface Labels { matter: string; matters: string; client: string; example: string; show: boolean }
export interface Org { id: string; name: string; sector: string; labels: Labels; ai_mode: 'rules' | 'mixed'; ai_threshold: number; tax_id: string; ai_available: boolean; edition: 'cloud' | 'personal' }
export interface Cabinet { id: string; slug: string; name: string; retention_years: number | null; ai_excluded: boolean; keywords: string[]; count: number; parent_id: string | null }
export interface Matter { id: string; reference: string; title: string; client_name: string; restricted: boolean; ai_excluded: boolean; closed: boolean; count: number; members: string[] }
export interface Fields { fecha?: string; importe?: number; base?: number; iva?: number; irpf?: number; nif?: string[]; numero?: string; emisor?: string }
export interface DocRow {
  id: string; title: string; status: Status; cabinet_id: string | null; matter_id: string | null; fields: Fields;
  confidence: number | null; classified_by: 'rules' | 'ai' | 'manual'; source: string; doc_date: string | null;
  retain_until: string | null; created_at: string; suggested_cabinet_id: string | null;
  filename: string; mime: string; size_bytes: number; snippet: string | null;
}
export interface DocDetail {
  document: Omit<DocRow, 'filename' | 'mime' | 'size_bytes' | 'snippet' | 'suggested_cabinet_id'> & { classification: { motivo?: string; sugerido?: string | null; ia?: unknown }; current_version: number; text_excerpt: string; has_text: boolean };
  versions: Array<{ version: number; filename: string; mime: string; size_bytes: number; created_at: string; user_name: string | null }>;
  events: Array<{ kind: string; detail: Record<string, unknown>; created_at: string; user_name: string | null }>;
}

export const STATUS_LABEL: Record<Status, string> = { borrador: 'Borrador', revision: 'En revisión', aprobado: 'Aprobado', rechazado: 'Rechazado' };
export const fmtDate = (s?: string | null) => s ? new Date(s).toLocaleDateString('es-ES') : '—';
export const fmtDateTime = (s: string) => new Date(s).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
export const fmtEuro = (n?: number) => n === undefined || n === null ? '—' : n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
export const fmtSize = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
