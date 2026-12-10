// Importes de una factura: base imponible, IVA, retención (IRPF) y total.
//
// El texto llega de PDF con capa de texto o de OCR, así que las etiquetas y las cifras pueden estar:
//  · en la misma línea («Base imponible ...... 1.250,00 €»);
//  · en la línea siguiente («TOTAL» y debajo «1.512,50 €»);
//  · en forma de tabla: una fila de títulos y debajo una fila de cifras
//    («Base imponible  % IVA  Cuota IVA  Total» / «500,00  21 %  105,00  605,00»).
// Se recogen todos los candidatos y al final se eligen los que cuadran entre sí (base + IVA − IRPF = total).

export interface Amounts { base?: number; iva?: number; irpf?: number; total?: number }

type Kind = 'base' | 'pct' | 'iva' | 'irpf' | 'total' | 'other';

// Por orden: las etiquetas más concretas primero, para que «Total IVA» no se tome por «Total».
// El texto ya está en minúsculas y sin acentos.
const LABELS: Array<[Kind, RegExp]> = [
  ['total', /\btotal\s*\(?\s*(?:i\.?v\.?a\.?|impuestos)\s+incl\w*\s*\)?/g],
  ['other', /\(?\s*\b(?:i\.?v\.?a\.?|impuestos)\s+incl\w*\s*\)?/g],
  ['pct', /(?:%\s*(?:de\s+)?i\.?v\.?a\.?|\btipo(?:\s+(?:de\s+)?i\.?v\.?a\.?)?|\bi\.?v\.?a\.?\s*%(?!\s*[a-z])|\bporcentaje|%\s*irpf|\birpf\s*%(?!\s*[a-z])|%\s*ret\.?)/g],
  ['base', /\b(?:total\s+)?(?:base\s+imponible|b\.\s*imponible|base\s+imp\.?|bases?\s+imponibles|base)\b|\bimporte\s+neto\b(?!\s+a\s+pagar)|(?<!total\s)\bneto\b(?!\s+a\s+pagar)|\bsubtotal\b|\bsuma\b/g],
  ['irpf', /\b(?:retencion(?:\s+(?:de\s+)?irpf)?|ret\.\s*irpf|irpf|retenciones)\b/g],
  ['iva', /\b(?:total\s+|cuota\s+(?:de\s+)?|importe\s+)?i\.?v\.?a\.?(?=[\s(:.\d%]|$)|\bcuotas?\b|\bimpuestos?\b/g],
  ['total', /\b(?:importe\s+total|total\s+(?:factura|a\s+pagar|documento|importe|eur|euros|neto\s+a\s+pagar|general)|total|liquido\s+a\s+(?:pagar|percibir)|a\s+pagar)\b/g],
  // Columnas de las líneas de detalle: se reconocen para que la tabla de títulos cuadre con la de cifras.
  ['other', /\b(?:cantidad|cant\.|uds?\.?|unidades|precio(?:\s+unit\w*)?|p\.\s*unit\w*|descuento|dto\.?|concepto|descripcion|referencia|ref\.)\b/g],
];

// Una cifra (los espacios normales separan columnas, no miles): 1.234,56 · 1234,56 · 1,234.56 · 1234.56 · 1.234 · 1234 (con signo opcional).
const NUM = /(?<![\d/.,-])(-\s?)?(\d{1,3}(?:[.\u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?|\d{1,3}(?:,\d{3})+\.\d{1,2}|\d+(?:[.,]\d{1,2})?)(?![\d/])/g;

interface Num { value: number; at: number; end: number; money: boolean; pct: boolean }
interface Label { kind: Kind; at: number; end: number }

export function parseAmount(raw: string): number {
  let s = raw.replace(/[\s ]/g, '');
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // El último separador es el decimal.
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = /^\d{1,3}(?:,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (lastDot >= 0) {
    if (/\.\d{3}$/.test(s)) s = s.replace(/\./g, ''); // 1.234 → mil doscientos treinta y cuatro
  }
  return Math.round(Number(s) * 100) / 100;
}

const unaccent = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function labelsIn(line: string): Label[] {
  const masked = line.split('');
  const out: Label[] = [];
  for (const [kind, re] of LABELS) {
    re.lastIndex = 0;
    const cur = masked.join('');
    for (const m of cur.matchAll(re)) {
      if (m.index === undefined || !m[0].trim()) continue;
      out.push({ kind, at: m.index, end: m.index + m[0].length });
      for (let i = m.index; i < m.index + m[0].length; i++) masked[i] = ' ';
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

function numbersIn(line: string, labels: Label[]): Num[] {
  const out: Num[] = [];
  for (const m of line.matchAll(NUM)) {
    if (m.index === undefined) continue;
    const at = m.index, end = at + m[0].length;
    if (labels.some(l => at < l.end && end > l.at)) continue;
    const before = line.slice(Math.max(0, at - 3), at), after = line.slice(end, end + 6);
    const pct = /^\s?%/.test(after);
    const euro = /^\s*(?:€|eur\b|euros?\b)/.test(after) || /€\s*$/.test(before) || /eur\s*$/.test(before);
    const decimals = /[.,]\d{1,2}$/.test(m[2]) && !/^\d{1,3}[.]\d{3}$/.test(m[2]);
    // Fechas, horas, teléfonos y códigos no son importes.
    if (/^[:/]\d/.test(after) || /\d[:/]$/.test(before)) continue;
    let value = parseAmount(m[2]);
    if (!Number.isFinite(value)) continue;
    const negative = !!m[1] || /\(\s*$/.test(before) && /^\s*\)/.test(after);
    if (negative) value = -value;
    out.push({ value, at, end, money: !pct && (euro || decimals), pct });
  }
  return out;
}

/** Recoge pares etiqueta → importe del texto. */
function collect(text: string): Map<Kind, number[]> {
  const found = new Map<Kind, number[]>();
  const add = (k: Kind, v: number) => { if (k === 'pct' || k === 'other') return; (found.get(k) ?? found.set(k, []).get(k)!).push(v); };
  const lines = text.split(/\r?\n/).map(l => unaccent(l));
  const parsed = lines.map(l => { const labels = labelsIn(l); return { labels, nums: numbersIn(l, labels) }; });

  for (let i = 0; i < parsed.length; i++) {
    const { labels, nums } = parsed[i];
    if (!labels.length) continue;
    const money = nums.filter(n => n.money || n.pct);

    // Una sola etiqueta y una cifra entera sin «€» ni decimales («TOTAL 150»). No se toman años.
    if (!money.length && labels.length === 1 && labels[0].kind !== 'pct' && labels[0].kind !== 'other') {
      const n = nums.find(x => x.at >= labels[0].end && !(Number.isInteger(x.value) && x.value >= 1900 && x.value <= 2100));
      if (n) { add(labels[0].kind, n.value); continue; }
    }

    if (money.length) {
      // En la misma línea: a cada etiqueta, la primera cifra que va detrás de ella y antes de la siguiente etiqueta.
      // Si las cifras van todas al final («Base imponible IVA 21% Total  100,00 21,00 121,00»), se reparten en orden.
      const afterLast = money.filter(n => n.at >= labels[labels.length - 1].end);
      if (labels.length > 1 && afterLast.length >= labels.length && money.every(n => n.at >= labels[labels.length - 1].end)) {
        assign(labels, afterLast, add);
        continue;
      }
      labels.forEach((l, k) => {
        const next = labels[k + 1]?.at ?? Infinity;
        const n = money.find(x => x.at >= l.end && x.at < next);
        if (n && !n.pct && n.money) add(l.kind, n.value);
        else if (n?.pct && l.kind !== 'pct') {
          // «IVA 21 % 21,00»: el porcentaje no es la cuota; se toma la cifra siguiente.
          const m2 = money.find(x => x.at > n.end && x.at < next && x.money);
          if (m2) add(l.kind, m2.value);
        }
      });
      continue;
    }

    // Títulos sin cifras: las cifras están debajo. Se juntan las líneas de títulos seguidas
    // y las líneas de cifras que vienen después (tabla o columna).
    const heads: Label[] = [];
    let j = i;
    while (j < parsed.length && parsed[j].labels.length && !parsed[j].nums.some(n => n.money)) { heads.push(...parsed[j].labels); j++; }
    while (j < parsed.length && !lines[j].trim()) j++;
    const values: Num[] = [];
    let k = j;
    while (k < parsed.length && !parsed[k].labels.length && parsed[k].nums.some(n => n.money || n.pct) && k - j < heads.length + 1) {
      values.push(...parsed[k].nums); k++;
    }
    if (values.length) assign(heads, values, add);
    i = Math.max(i, j - 1);
  }
  return found;
}

/** Reparte cifras entre títulos por orden; si sobran cifras, las de los títulos van al final (los totales suelen ir a la derecha). */
function assign(heads: Label[], values: Num[], add: (k: Kind, v: number) => void): void {
  if (values.length < heads.length) {
    // Menos cifras que títulos: solo es fiable si hay un único título de importe.
    const money = heads.filter(h => h.kind !== 'other' && h.kind !== 'pct');
    if (money.length === 1 && values.filter(v => v.money).length === 1) add(money[0].kind, values.find(v => v.money)!.value);
    return;
  }
  const vals = values.slice(values.length - heads.length);
  heads.forEach((h, idx) => { const v = vals[idx]; if (v.money && !v.pct) add(h.kind, v.value); });
}

const near = (a: number, b: number) => Math.abs(a - b) <= 0.02 + Math.abs(b) * 0.0005;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Opciones para una cantidad que puede aparecer varias veces o repartida en varias líneas (varios tipos de IVA). */
function options(vals: number[] | undefined): number[] {
  if (!vals?.length) return [];
  const distinct = [...new Set(vals.map(v => Math.abs(v)).filter(v => v > 0))];
  const sum = r2(distinct.reduce((a, b) => a + b, 0));
  return distinct.length > 1 ? [...distinct, sum] : distinct;
}

export function extractAmounts(text: string): Amounts {
  const f = collect(text);
  const totals = options(f.get('total')), bases = options(f.get('base')), ivas = options(f.get('iva'));
  const irpfs = options(f.get('irpf'));

  // Primero, la combinación que cuadra: base + IVA − IRPF = total.
  for (const t of [...totals].sort((a, b) => b - a)) {
    for (const b of bases) for (const v of ivas) {
      for (const r of [0, ...irpfs]) if (near(b + v - r, t)) return clean({ base: b, iva: v, irpf: r || undefined, total: t });
    }
  }
  const out: Amounts = {};
  out.total = totals.length ? Math.max(...totals) : undefined;
  // Base: la que no pasa del total (con varias, la mayor que cuadre).
  const okBases = bases.filter(b => out.total === undefined || b <= out.total + 0.01);
  out.base = okBases.length ? Math.max(...okBases) : undefined;
  if (out.base !== undefined && out.total !== undefined) {
    // IVA que cuadra con base y total.
    const v = ivas.find(x => near(out.base! + x, out.total!) || irpfs.some(r => near(out.base! + x - r, out.total!)));
    // Si ninguna cuadra (p. ej. «IVA 21 %» en las líneas de detalle), el IVA es lo que va de la base al total.
    const derived = r2(out.total - out.base + (irpfs[0] ?? 0));
    out.iva = v ?? (derived >= 0 && derived <= out.base * 0.3 ? derived : undefined);
  } else {
    out.iva = ivas.length ? ivas[0] : undefined;
  }
  out.irpf = irpfs.length ? irpfs[0] : undefined;
  if (out.total === undefined && out.base !== undefined && out.iva !== undefined) out.total = r2(out.base + out.iva - (out.irpf ?? 0));
  if (out.iva !== undefined && !Number.isFinite(out.iva)) delete out.iva;
  return clean(out);
}

function clean(a: Amounts): Amounts {
  const out: Amounts = {};
  for (const k of ['base', 'iva', 'irpf', 'total'] as const) {
    const v = a[k];
    if (v !== undefined && Number.isFinite(v) && v >= 0 && v < 1e9) out[k] = r2(v);
  }
  return out;
}
