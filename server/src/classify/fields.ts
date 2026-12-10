import { extractAmounts } from './amounts.js';

/** Campos que se extraen con expresiones regulares, sin IA. */
export interface Fields {
  fecha?: string;      // AAAA-MM-DD
  importe?: number;    // total en euros
  base?: number;       // base imponible
  iva?: number;        // cuota de IVA
  irpf?: number;       // retención de IRPF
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
  const a = extractAmounts(text);
  if (a.total !== undefined) out.importe = a.total;
  if (a.base !== undefined) out.base = a.base;
  if (a.iva !== undefined) out.iva = a.iva;
  if (a.irpf !== undefined) out.irpf = a.irpf;
  const nifs = [...new Set((text.match(NIF_RE) ?? []).map(normalizeNif))];
  if (nifs.length) out.nif = nifs.slice(0, 5);
  const numero = invoiceNumber(text);
  if (numero) out.numero = numero;
  return out;
}

// «Nº», también como lo lee el OCR: «N°», «No», «N9», «NS», «N?».
const NO = String.raw`(?:n\s?[º°o9s?]\.?|n\.|num\.?|n[uú]m(?:ero)?)`;
const NUM_RE = [
  new RegExp(String.raw`(?:factura|fra\.?)\s*${NO}\s*:?\s*([A-Z0-9][A-Z0-9\/.-]{0,24})`, 'i'),            // Factura nº 123
  new RegExp(String.raw`${NO}\s*(?:de\s+)?(?:factura|fra\.?)\s*:?\s*([A-Z0-9][A-Z0-9\/.-]{0,24})`, 'i'),   // Nº factura: 123 · Número de factura 123
  new RegExp(String.raw`(?:^|\n)\s*factura\s*:\s*([A-Z0-9][A-Z0-9\/.-]{0,24})`, 'i'),                        // Factura: 123
];

/** Número de factura. Tiene que llevar al menos una cifra (así no se toma «factura» ni «fecha»). */
export function invoiceNumber(text: string): string | undefined {
  for (const re of NUM_RE) {
    const m = text.match(re);
    const v = m?.[1].replace(/[.\-/]+$/, '');
    if (v && /\d/.test(v)) return v;
  }
  return undefined;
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
    // Solo el NIF en su línea («CIF: B12345678»): el nombre suele ir justo encima, en la cabecera.
    if (clean(line.slice(0, m.index) + line.slice(m.index + m[0].length)).length === 0) {
      const lines = text.split(/\r?\n/);
      const idx = lines.indexOf(line);
      for (let k = idx - 1; k >= Math.max(0, idx - 2); k--) {
        const prev = lines[k].trim();
        if (!prev) continue;
        const letters = (prev.match(/\p{L}/gu) ?? []).length;
        if (letters < 3 || prev.length > 80 || /\d{3}/.test(prev)) break;
        if (/^(?:cliente|destinatario|facturar a|factura|fecha|datos)\b/i.test(prev) || /:/.test(prev)) break;
        return prev;
      }
    }
  }
  return undefined;
}
