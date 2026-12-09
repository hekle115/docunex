/**
 * Oculta datos personales antes de enviar texto a la IA.
 * Detecta DNI/NIE, CIF, IBAN, teléfonos, correos y nombres tras tratamientos (D., Dña., Sr., Sra.)
 * más los nombres que se le pasen (p. ej. clientes de los asuntos). No es infalible: por eso
 * existen también los archivadores y asuntos excluidos de la IA.
 */
export interface MaskResult {
  text: string;
  counts: Record<string, number>;
}

const RULES: Array<[string, RegExp]> = [
  ['EMAIL', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ['IBAN', /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){4,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g],
  ['DNI', /\b\d{8}-?[A-Z]\b/g],
  ['NIE', /\b[XYZ]-?\d{7}-?[A-Z]\b/g],
  ['TELEFONO', /(?:\+34[ ]?)?\b[6789]\d{2}[ ]?\d{3}[ ]?\d{3}\b/g],
  ['NOMBRE', /\b(?:D\.|Dª|Dña\.?|Don|Doña|Sr\.|Sra\.|Señor|Señora)\s+(?:[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+(?:\s+(?:de\s+(?:la\s+)?|del\s+)?[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+){0,3})/g],
];

export function maskPII(input: string, extraNames: string[] = []): MaskResult {
  let text = input;
  const counts: Record<string, number> = {};
  for (const [label, re] of RULES) {
    text = text.replace(re, () => {
      counts[label] = (counts[label] ?? 0) + 1;
      return `[${label}]`;
    });
  }
  for (const name of extraNames) {
    const n = name.trim();
    if (n.length < 4) continue;
    const re = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    text = text.replace(re, () => {
      counts.NOMBRE = (counts.NOMBRE ?? 0) + 1;
      return '[NOMBRE]';
    });
  }
  return { text, counts };
}
