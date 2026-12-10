/** Campos que se extraen con expresiones regulares, sin IA. */
export interface Fields {
  fecha?: string;      // AAAA-MM-DD
  importe?: number;    // total en euros
  nif?: string[];      // NIF/CIF encontrados
  numero?: string;     // nº de factura u otro documento
  emisor?: string;
}

const NIF_RE = /\b(?:[ABCDEFGHJNPQRSUVW]-?\d{7}-?[0-9A-J]|\d{8}-?[A-Z]|[XYZ]-?\d{7}-?[A-Z])\b/g;

export function normalizeNif(s: string): string {
  return s.replace(/-/g, '').toUpperCase();
}

export function extractFields(text: string): Fields {
  const out: Fields = {};
  const fecha = text.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})\b/);
  if (fecha) {
    const [, d, m, y] = fecha;
    const dd = Number(d), mm = Number(m);
    if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) out.fecha = `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  }
  const total = text.match(/total(?:\s+(?:factura|a\s+pagar|importe))?\s*:?\s*(?:€\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2})?)\s*(?:€|eur)/i);
  if (total) out.importe = parseEuro(total[1]);
  const nifs = [...new Set((text.match(NIF_RE) ?? []).map(normalizeNif))];
  if (nifs.length) out.nif = nifs.slice(0, 5);
  const num = text.match(/(?:factura|fra\.?)\s*(?:n[º°o.]*|número)\s*:?\s*([A-Z0-9][A-Z0-9\/-]{1,20})/i);
  if (num) out.numero = num[1];
  return out;
}

export function parseEuro(s: string): number {
  // «1.234,56» → 1234.56 ; «1234.56» → 1234.56
  const n = /,\d{2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s;
  return Math.round(Number(n) * 100) / 100;
}

/**
 * Nombre del emisor: lo que acompaña a su NIF en la misma línea
 * («Papelería Central SL - CIF B12345678» → «Papelería Central SL»).
 */
export function issuerName(text: string, nif: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const m = [...line.matchAll(NIF_RE)].find(x => normalizeNif(x[0]) === nif);
    if (!m || m.index === undefined) continue;
    const clean = (s: string) => s
      .replace(/\b(?:C\.?I\.?F|N\.?I\.?F|D\.?N\.?I|N\.?I\.?E)\b\.?\s*:?/gi, ' ')
      .replace(/^(?:emisor|proveedor|raz[oó]n social|empresa|de)\s*:\s*/i, '')
      .replace(/[\s,;:|·–-]+$/u, '').replace(/^[\s,;:|·–-]+/u, '').replace(/\s+/g, ' ').trim();
    for (const part of [line.slice(0, m.index), line.slice(m.index + m[0].length)]) {
      const name = clean(part);
      if (/^(?:cliente|destinatario|facturar a)\b/i.test(name)) continue;
      if ((name.match(/\p{L}/gu) ?? []).length >= 3 && name.length <= 80) return name;
    }
  }
  return undefined;
}
