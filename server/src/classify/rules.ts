import type { Fields } from './fields.js';

export interface CabinetRule {
  id: string;
  slug: string;
  name: string;
  keywords: string[];
  ai_excluded: boolean;
  /** Archivador padre: una subcarpeta hereda sus palabras clave y gana si además coinciden las suyas. */
  parent_id?: string | null;
}
export interface MatterRule {
  id: string;
  reference: string;
  client_name: string;
  ai_excluded: boolean;
}
export interface RuleInput {
  text: string;
  filename: string;
  fields: Fields;
  cabinets: CabinetRule[];
  matters: MatterRule[];
  learned: Map<string, string>; // NIF → cabinet_id
}
export interface RuleResult {
  cabinetId: string | null;
  confidence: number;
  matterId: string | null;
  reason: string;
  /** El documento parece de un archivador o asunto excluido de la IA. */
  sensitive: boolean;
}

export function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function count(hay: string, needle: string): number {
  if (!needle) return 0;
  const re = new RegExp(`(?<![a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'g');
  return Math.min(3, (hay.match(re) ?? []).length);
}

export function classifyByRules(input: RuleInput): RuleResult {
  const text = norm(input.text.slice(0, 20_000));
  const name = norm(input.filename.replace(/[_.-]+/g, ' '));

  // 1. Asunto: su referencia aparece en el texto o en el nombre del archivo.
  let matter: MatterRule | undefined;
  for (const m of input.matters) {
    const ref = norm(m.reference);
    if (ref.length >= 3 && (text.includes(ref) || name.includes(ref))) { matter = m; break; }
  }
  if (!matter) {
    const byClient = input.matters.filter(m => m.client_name.length >= 4 && text.includes(norm(m.client_name)));
    if (byClient.length === 1) matter = byClient[0];
  }

  // 2. Lo aprendido de correcciones: emisores (NIF) ya archivados antes. Si apuntan a archivadores distintos, no se usa.
  const learnedCabs = new Set((input.fields.nif ?? []).map(n => input.learned.get(n)).filter((x): x is string => !!x));
  if (learnedCabs.size === 1) {
    const c = input.cabinets.find(x => learnedCabs.has(x.id));
    if (c) {
      return { cabinetId: c.id, confidence: 0.95, matterId: matter?.id ?? null, reason: `Emisor ya archivado antes en «${c.name}»`, sensitive: c.ai_excluded || !!matter?.ai_excluded };
    }
  }

  // 3. Palabras clave de cada archivador (el nombre del archivo cuenta doble). Una subcarpeta suma las de sus padres.
  const byId = new Map(input.cabinets.map(c => [c.id, c]));
  const own = new Map(input.cabinets.map(c => {
    let s = 0;
    const hits: string[] = [];
    for (const kw of c.keywords) {
      const k = norm(kw.trim());
      const n = count(text, k) + 2 * count(name, k);
      if (n) { s += n; hits.push(kw); }
    }
    return [c.id, { s, hits }];
  }));
  const lineage = (c: CabinetRule): CabinetRule[] => {
    const out: CabinetRule[] = [];
    for (let x: CabinetRule | undefined = c; x && out.length < 10; x = x.parent_id ? byId.get(x.parent_id) : undefined) out.push(x);
    return out;
  };
  const scores = input.cabinets.map(c => {
    const line = lineage(c);
    return {
      c, line, own: own.get(c.id)!.s,
      s: line.reduce((t, x) => t + own.get(x.id)!.s, 0),
      hits: line.flatMap(x => own.get(x.id)!.hits),
    };
  // Con la misma puntuación gana la carpeta con coincidencias propias y, si no, la menos profunda.
  }).sort((a, b) => b.s - a.s || Number(b.own > 0) - Number(a.own > 0) || a.line.length - b.line.length);

  const sensitive = scores.some(x => x.c.ai_excluded && x.s > 0) || !!matter?.ai_excluded;
  const best = scores[0];
  if (!best || best.s === 0) {
    return { cabinetId: null, confidence: 0, matterId: matter?.id ?? null, reason: 'Ninguna palabra clave coincide', sensitive };
  }
  // El margen se mide frente a otras ramas, no frente a los padres o hijos del ganador.
  const related = (x: typeof best) => x.line.some(y => y.id === best.c.id) || best.line.some(y => y.id === x.c.id);
  const second = scores.find(x => x !== best && !related(x))?.s ?? 0;
  const margin = (best.s - second) / best.s;
  const confidence = Math.min(0.95, 0.35 + 0.1 * Math.min(best.s, 4) + 0.2 * margin);
  return {
    cabinetId: best.c.id,
    confidence: Math.round(confidence * 100) / 100,
    matterId: matter?.id ?? null,
    reason: `Palabras clave: ${best.hits.slice(0, 5).join(', ')}`,
    sensitive,
  };
}
