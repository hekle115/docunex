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

/** Un DNI, NIE o CIF escrito como palabra clave (con o sin separadores), ya normalizado; si no, null. */
export function idKeyword(k: string): string | null {
  const c = k.replace(/[\s.\-]/g, '');
  return /^(?:\d{8}[a-z]|[xyz]\d{7}[a-z]|[abcdefghjnpqrsuvw]\d{7}[0-9a-j])$/.test(c) ? c : null;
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

  // Palabras clave de cada archivador (el nombre del archivo cuenta doble). Una subcarpeta suma las de sus padres.
  // Un DNI/NIF como palabra clave identifica a una persona o empresa: se busca con o sin puntos, guiones o espacios,
  // y también entre los NIF leídos del documento.
  const docNifs = new Set((input.fields.nif ?? []).map(n => n.toUpperCase()));
  const byId = new Map(input.cabinets.map(c => [c.id, c]));
  const own = new Map(input.cabinets.map(c => {
    let s = 0;
    let idHit = false, hasId = false;
    const hits: string[] = [];
    for (const kw of c.keywords) {
      const k = norm(kw.trim());
      let n: number;
      const id = idKeyword(k);
      if (id) {
        hasId = true;
        const re = new RegExp(`(?<![a-z0-9])${[...id].join('[\\s.\\-]?')}(?![a-z0-9])`, 'g');
        n = Math.min(3, (text.match(re) ?? []).length) + 2 * Math.min(3, (name.match(re) ?? []).length);
        if (!n && docNifs.has(id.toUpperCase())) n = 1;
        if (n) idHit = true;
      } else {
        n = count(text, k) + 2 * count(name, k);
      }
      if (n) { s += n; hits.push(kw); }
    }
    return [c.id, { s, hits, hasId, idHit }];
  }));
  const lineage = (c: CabinetRule): CabinetRule[] => {
    const out: CabinetRule[] = [];
    for (let x: CabinetRule | undefined = c; x && out.length < 10; x = x.parent_id ? byId.get(x.parent_id) : undefined) out.push(x);
    return out;
  };
  // Carpetas de una persona o empresa (con su DNI/NIF entre las palabras clave) que aparecen en el documento:
  // el documento va dentro de una de ellas, sea del tipo que sea.
  const owners = input.cabinets.filter(c => own.get(c.id)!.idHit);
  const inOwner = (c: CabinetRule) => owners.length === 0 || lineage(c).some(x => own.get(x.id)!.idHit);
  // Lo aprendido no lleva a la carpeta de otra persona: hace falta que su DNI/NIF aparezca.
  const learnedOk = (c: CabinetRule) => inOwner(c) && lineage(c).every(x => !own.get(x.id)!.hasId || own.get(x.id)!.idHit);

  // 2. Lo aprendido de correcciones: emisores (NIF) ya archivados antes. Si apuntan a archivadores distintos, no se usa.
  const learnedCabs = new Set((input.fields.nif ?? []).map(n => input.learned.get(n)).filter((x): x is string => !!x));
  if (learnedCabs.size === 1) {
    const c = input.cabinets.find(x => learnedCabs.has(x.id));
    if (c && learnedOk(c)) {
      return { cabinetId: c.id, confidence: 0.95, matterId: matter?.id ?? null, reason: `Emisor ya archivado antes en «${c.name}»`, sensitive: c.ai_excluded || !!matter?.ai_excluded };
    }
  }

  // 3. Palabras clave.
  const scores = input.cabinets.filter(inOwner).map(c => {
    const line = lineage(c);
    return {
      c, line, own: own.get(c.id)!.s,
      s: line.reduce((t, x) => t + own.get(x.id)!.s, 0),
      hits: line.flatMap(x => own.get(x.id)!.hits),
    };
  // Con la misma puntuación gana la carpeta con coincidencias propias y, si no, la menos profunda.
  }).sort((a, b) => b.s - a.s || Number(b.own > 0) - Number(a.own > 0) || a.line.length - b.line.length);

  const sensitive = input.cabinets.some(c => c.ai_excluded && lineage(c).some(x => own.get(x.id)!.s > 0)) || !!matter?.ai_excluded;
  const best = scores[0];
  if (!best || best.s === 0) {
    return { cabinetId: null, confidence: 0, matterId: matter?.id ?? null, reason: 'Ninguna palabra clave coincide', sensitive };
  }
  // El margen se mide frente a otras ramas, no frente a los padres o hijos del ganador.
  const related = (x: typeof best) => x.line.some(y => y.id === best.c.id) || best.line.some(y => y.id === x.c.id);
  const second = scores.find(x => x !== best && !related(x))?.s ?? 0;
  const margin = (best.s - second) / best.s;
  let confidence = Math.min(0.95, 0.35 + 0.1 * Math.min(best.s, 4) + 0.2 * margin);
  // Si el DNI/NIF de una sola persona aparece, su carpeta es segura aunque el tipo de documento no lo sea.
  const ownerIds = new Set(owners.map(o => lineage(o).find(x => own.get(x.id)!.idHit)!.id));
  if (ownerIds.size === 1) confidence = Math.max(confidence, 0.85);
  return {
    cabinetId: best.c.id,
    confidence: Math.round(confidence * 100) / 100,
    matterId: matter?.id ?? null,
    reason: `Palabras clave: ${best.hits.slice(0, 5).join(', ')}`,
    sensitive,
  };
}
