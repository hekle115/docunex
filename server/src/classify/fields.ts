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

const CLIENT_MARK = /\b(?:cliente|destinatario|facturar\s+a|datos\s+del\s+cliente|enviar\s+a|direcci[oó]n\s+de\s+env[ií]o|comprador)\b/i;
// Líneas de dirección o contacto (con cifras: calle y número, código postal, teléfono…).
const ADDRESS = /\d|^(?:c\/|calle|avda|avenida|plaza|pza|paseo|ctra|carretera|pol\.|pol[ií]gono|apartado|tel|tfno|email|www\.)/i;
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
  const nifs = [...new Set([...(text.match(NIF_RE) ?? []).map(normalizeNif), ...repairedNifs(text)])];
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
    // El NIF tal cual, o como lo dejó el OCR antes de repararlo (las mismas cifras con un carácter mal leído).
    const m = [...line.matchAll(NIF_RE)].find(x => normalizeNif(x[0]) === nif)
      ?? [...line.matchAll(/\b\d{9}\b/g)].find(x => repairedNifs(`NIF ${x[0]}`).includes(nif));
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
    // Solo el NIF en su línea («CIF: B12345678»): el nombre suele ir encima, a veces con la dirección en medio.
    if (clean(line.slice(0, m.index) + line.slice(m.index + m[0].length)).length === 0) {
      const lines = text.split(/\r?\n/);
      const idx = lines.indexOf(line);
      for (let k = idx - 1; k >= Math.max(0, idx - 3); k--) {
        const prev = lines[k].trim();
        if (!prev || ADDRESS.test(prev)) continue;
        const letters = (prev.match(/\p{L}/gu) ?? []).length;
        if (letters < 3 || prev.length > 80) break;
        if (CLIENT_MARK.test(prev) || /^(?:factura|fecha|datos)\b/i.test(prev) || /:/.test(prev)) break;
        return prev;
      }
    }
  }
  return undefined;
}

const DNI_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';

/** Dígito o letra de control de un CIF (letra + 7 cifras + control). */
function cifControl(body: string): { digit: string; letter: string } {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = Number(body[i]);
    if (i % 2 === 0) { const x = d * 2; sum += Math.floor(x / 10) + (x % 10); } else sum += d;
  }
  const c = (10 - (sum % 10)) % 10;
  return { digit: String(c), letter: 'JABCDEFGHI'[c] };
}

/**
 * NIF que el OCR ha leído mal junto a una etiqueta «CIF/NIF/DNI»: la letra final del DNI como cifra
 * («123456787» → «12345678Z») o la B inicial del CIF como 8 («812345674» → «B12345674»).
 * Solo se aceptan si el control cuadra.
 */
export function repairedNifs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(?:N\.?\s?I\.?\s?F|C\.?\s?I\.?\s?F|D\.?\s?N\.?\s?I)\.?\s*:?\s*([0-9]{9})\b/gi)) {
    const t = m[1];
    const dni = t.slice(0, 8);
    out.push(dni + DNI_LETTERS[Number(dni) % 23]);
    if (t[0] === '8') {
      const body = t.slice(1, 8), ctl = t[8];
      if (cifControl(body).digit === ctl) out.push('B' + body + ctl);
    }
  }
  // El DNI reparado solo vale si su letra difería solo en esa cifra mal leída: se acepta tal cual (es el mismo número).
  return [...new Set(out)];
}

// Formas jurídicas habituales al final del nombre de una empresa.
const LEGAL_FORM = /\b(?:S\.?\s?L\.?\s?(?:U|L|P|N\.?\s?E)?\.?|S\.?\s?A\.?\s?U?\.?|S\.?\s?C\.?\s?P\.?|S\.?\s?C\.?|C\.?\s?B\.?|S\.?\s?Coop\.?(?:\s?And\.?)?|Sociedad\s+(?:Limitada|An[oó]nima)(?:\s+Unipersonal)?|Cooperativa)\s*$/i;
const unacc = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Emisor de una factura, por orden de fiabilidad:
 *  1. una línea «Emisor: …», «Proveedor: …» o «Razón social: …»;
 *  2. el nombre junto a su NIF (o justo encima);
 *  3. la primera línea con forma de empresa («… SL», «… S.A.») que no sea del cliente ni la propia.
 */
export function guessIssuer(text: string, opts: { nif?: string; nifs?: string[]; ownName?: string } = {}): string | undefined {
  const own = opts.ownName ? unacc(opts.ownName).replace(/[^a-z0-9]/g, '') : '';
  const isOwn = (name: string) => !!own && own.length >= 4 && unacc(name).replace(/[^a-z0-9]/g, '').includes(own);
  const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,;:|·–-]+|[\s,;:|·–-]+$/gu, '').trim();

  const label = text.match(/^\s*(?:emisor|proveedor|raz[oó]n\s+social|empresa\s+emisora|vendedor|expedida\s+por)\s*:\s*(.{3,80})$/im);
  if (label) {
    const name = tidy(label[1].replace(NIF_RE, '').replace(/\b(?:C\.?I\.?F|N\.?I\.?F)\b\.?\s*:?/gi, ''));
    if (name && !isOwn(name)) return name;
  }
  const lines = text.split(/\r?\n/);
  // NIF del emisor: los que no están en el bloque del cliente.
  const clientLines = new Set<number>();
  lines.forEach((l, i) => { if (CLIENT_MARK.test(l)) for (let k = i; k <= i + 3; k++) clientLines.add(k); });
  const inClient = (nif: string) => lines.some((l, i) => clientLines.has(i) && normalizeNif(l).includes(nif));
  for (const nif of [...(opts.nifs ?? []), ...(opts.nif ? [opts.nif] : [])]) {
    if (inClient(nif)) continue;
    const name = issuerName(text, nif);
    if (name && !isOwn(name)) return name;
  }
  let clientUntil = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (CLIENT_MARK.test(line)) { clientUntil = i + 3; continue; }
    if (i <= clientUntil) continue;
    // El nombre puede ir seguido del CIF en la misma línea: se mira lo que hay antes.
    const part = tidy(line.split(/\s[-–|·]\s|\s*\b(?:C\.?I\.?F|N\.?I\.?F)\b/i)[0]);
    if (part.length > 80 || (part.match(/\p{L}/gu) ?? []).length < 4) continue;
    if (!LEGAL_FORM.test(part) || /^(?:inscrita|registro|domicilio|tomo|libro|folio)/i.test(part)) continue;
    if (isOwn(part)) continue;
    return part;
  }
  return undefined;
}
