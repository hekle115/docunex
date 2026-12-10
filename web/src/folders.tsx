import { useEffect, useState } from 'react';
import { api, type Cabinet, type Labels } from './api';

/** Archivador colocado en el árbol: profundidad, ruta completa y total con sus subcarpetas. */
export interface Folder extends Cabinet { depth: number; path: string; total: number; hasChildren: boolean }

/** Ordena los archivadores como árbol (cada padre seguido de sus subcarpetas). */
export function folderTree(list: Cabinet[]): Folder[] {
  const ids = new Set(list.map(c => c.id));
  const kids = new Map<string | null, Cabinet[]>();
  for (const c of list) {
    const p = c.parent_id && ids.has(c.parent_id) ? c.parent_id : null;
    kids.set(p, [...(kids.get(p) ?? []), c]);
  }
  const out: Folder[] = [];
  const walk = (parent: string | null, depth: number, prefix: string): number => {
    let sum = 0;
    for (const c of kids.get(parent) ?? []) {
      const path = prefix ? `${prefix} › ${c.name}` : c.name;
      const node: Folder = { ...c, depth, path, total: c.count, hasChildren: kids.has(c.id) };
      out.push(node);
      node.total += walk(c.id, depth + 1, path);
      sum += node.total;
    }
    return sum;
  };
  walk(null, 0, '');
  return out;
}

/** El archivador y todas sus subcarpetas. */
export function branch(list: Cabinet[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of list) if (c.parent_id && out.has(c.parent_id) && !out.has(c.id)) { out.add(c.id); grew = true; }
  }
  return out;
}

export interface SectorInfo { id: string; name: string; labels: Labels }

export function useSectors(): SectorInfo[] {
  const [s, setS] = useState<SectorInfo[]>([]);
  useEffect(() => { api.get<{ sectors: SectorInfo[] }>('/api/sectors').then(r => setS(r.sectors)); }, []);
  return s;
}

export function SectorSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const sectors = useSectors();
  return (
    <select value={value} onChange={e => onChange(e.target.value)}>
      {sectors.length === 0 && <option value={value}>…</option>}
      {sectors.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
}
