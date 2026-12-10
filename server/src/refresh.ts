// Relee los importes de los documentos guardados con una versión anterior de la lectura de campos.
// Solo usa el texto ya guardado (no vuelve a hacer OCR) y no pisa lo que el usuario haya corregido a mano.
import type { Db } from './db.js';
import { extractFields, guessIssuer, normalizeNif, parseEuro } from './classify/fields.js';

export const FIELDS_VERSION = 2;

/** Lo que devolvía la lectura del total hasta la versión 1, para saber si el usuario lo cambió. */
function legacyTotal(text: string): number | undefined {
  const m = text.match(/total(?:\s+(?:factura|a\s+pagar|importe))?\s*:?\s*(?:€\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2})?)\s*(?:€|eur)/i);
  return m ? parseEuro(m[1]) : undefined;
}

export async function refreshFields(db: Db, batch = 200): Promise<number> {
  let n = 0;
  for (;;) {
    const rows = (await db.query(
      `SELECT d.id, d.text, d.fields, o.tax_id, o.name AS org_name FROM documents d JOIN orgs o ON o.id = d.org_id
        WHERE d.fields_version < $1 ORDER BY d.created_at LIMIT $2`, [FIELDS_VERSION, batch])).rows;
    if (!rows.length) return n;
    for (const d of rows) {
      const fields = { ...(d.fields ?? {}) };
      const now = extractFields(d.text ?? '');
      for (const k of ['base', 'iva', 'irpf'] as const) if (fields[k] == null && now[k] !== undefined) fields[k] = now[k];
      const old = fields.importe;
      if (now.importe !== undefined && (old == null || old === legacyTotal(d.text ?? ''))) fields.importe = now.importe;
      // Número mal leído antes («factura») o sin leer; emisor que no se encontró.
      if (now.numero && (typeof fields.numero !== 'string' || !/\d/.test(fields.numero))) fields.numero = now.numero;
      if (now.nif?.length && JSON.stringify(now.nif) !== JSON.stringify(fields.nif)) fields.nif = [...new Set([...(fields.nif ?? []), ...now.nif])];
      if (!fields.emisor) {
        const own = normalizeNif(d.tax_id ?? '');
        const nif = (now.nif ?? []).find(n => n !== own);
        const name = guessIssuer(d.text ?? '', { nif, ownName: d.org_name });
        if (name) fields.emisor = name;
      }
      await db.query('UPDATE documents SET fields = $2, fields_version = $3 WHERE id = $1', [d.id, fields, FIELDS_VERSION]);
      n++;
    }
  }
}
