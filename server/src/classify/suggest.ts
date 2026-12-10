// Propone palabras clave para un archivador a partir de los documentos que ya tiene:
// términos (una o dos palabras) que aparecen en la mayoría de sus documentos y poco en los demás.
import { norm } from './rules.js';

const STOP = new Set(`
a al algo algun alguna algunas alguno algunos ante antes aqui asi aun aunque bajo bien cada como con contra cual cuales
cuando de del desde donde dos durante e el ella ellas ello ellos en entre era eran es esa esas ese eso esos esta estaba
estado estan estar este esto estos fue fueron ha haber habia han hasta hay la las le les lo los mas me mi mis mismo muy
nada ni no nos nosotros nuestra nuestro o os otra otras otro otros para pero poco por porque pues que quien se sea segun
ser si sido siempre sin sobre su sus tal tambien tan tanto te tiene tienen todo todos tras tu tus un una unas uno unos usted
ustedes vez y ya yo
dia dias mes meses ano anos fecha pagina total numero n no nº sr sra d dna don dona euros eur € via calle c/ tel telf telefono
email correo www http https com es s l sl sa slu cp
enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre
lunes martes miercoles jueves viernes sabado domingo
`.split(/\s+/).filter(Boolean));

export interface KeywordSuggestion { keyword: string; docs: number; total: number }

function terms(text: string): Set<string> {
  const words = norm(text.slice(0, 20_000)).split(/[^a-zñ]+/).filter(w => w.length >= 1 && w.length <= 30);
  const out = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!STOP.has(w) && w.length >= 4) out.add(w);
    const next = words[i + 1];
    // Parejas como «base imponible» o «parte de baja» (salta un «de/del/la» en medio).
    if (next && !STOP.has(w) && !STOP.has(next) && w.length >= 3 && next.length >= 3) out.add(`${w} ${next}`);
    const after = words[i + 2];
    if (next && after && ['de', 'del', 'la', 'el', 'a'].includes(next) && !STOP.has(w) && !STOP.has(after) && w.length >= 3 && after.length >= 3) out.add(`${w} ${next} ${after}`);
  }
  return out;
}

/**
 * inside: textos de los documentos del archivador; outside: textos de otros documentos de la organización.
 * existing: palabras clave que ya tiene (no se proponen otra vez).
 */
export function suggestKeywords(inside: string[], outside: string[], existing: string[], max = 12): KeywordSuggestion[] {
  const docs = inside.filter(t => t.trim().length > 0);
  if (docs.length < 2) return [];
  const have = new Set(existing.map(k => norm(k.trim())));
  const countIn = new Map<string, number>();
  for (const t of docs) for (const term of terms(t)) countIn.set(term, (countIn.get(term) ?? 0) + 1);
  const minDocs = Math.max(2, Math.ceil(docs.length * 0.5));
  const candidates = [...countIn].filter(([, n]) => n >= minDocs).map(([t]) => t);
  if (!candidates.length) return [];

  const others = outside.filter(t => t.trim().length > 0);
  const countOut = new Map<string, number>(candidates.map(c => [c, 0]));
  for (const t of others) for (const term of terms(t)) if (countOut.has(term)) countOut.set(term, countOut.get(term)! + 1);

  const scored = candidates.map(term => {
    const fin = countIn.get(term)! / docs.length;
    const fout = others.length ? countOut.get(term)! / others.length : 0;
    const words = term.split(' ').length;
    return { term, n: countIn.get(term)!, score: fin - 1.5 * fout + (words > 1 ? 0.05 : 0) };
  }).filter(x => x.score > 0.35 && !have.has(x.term))
    .sort((a, b) => b.score - a.score || b.term.length - a.term.length);

  // No repetir: si «base imponible» entra, «imponible» sobra (y al revés si la pareja es menos frecuente).
  const out: KeywordSuggestion[] = [];
  for (const x of scored) {
    if (out.some(o => o.keyword.includes(x.term) || x.term.includes(o.keyword))) continue;
    if ([...have].some(h => h.includes(x.term) || x.term.includes(h))) continue;
    out.push({ keyword: x.term, docs: x.n, total: docs.length });
    if (out.length >= max) break;
  }
  return out;
}
