import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

export const AiAnswer = z.object({
  cabinet: z.string().describe('slug del archivador elegido, o "ninguno"'),
  confidence: z.number().describe('de 0 a 1'),
  title: z.string().describe('título breve y descriptivo en español, sin datos personales'),
  fecha: z.string().describe('fecha del documento AAAA-MM-DD, o cadena vacía'),
  importe: z.number().describe('importe total en euros, o 0 si no hay'),
  reason: z.string().describe('una frase con el motivo'),
});
export type AiAnswer = z.infer<typeof AiAnswer>;

export interface AiClassifier {
  model: string;
  classify(maskedText: string, cabinets: Array<{ slug: string; name: string }>): Promise<AiAnswer | null>;
}

const SYSTEM = `Clasificas documentos de un gestor documental español (despachos de abogados y empresas).
Recibes el texto de las primeras páginas de un documento, con los datos personales sustituidos por marcadores como [DNI] o [NOMBRE], y la lista de archivadores disponibles.
Elige el archivador más adecuado por su slug. Si ninguno encaja, responde "ninguno".
La confianza debe reflejar lo seguro que estás: por debajo de 0.7 si dudas entre dos archivadores o el texto es pobre.
El título no debe contener datos personales ni marcadores.`;

export function createClaudeClassifier(model: string): AiClassifier {
  const client = new Anthropic();
  return {
    model,
    async classify(maskedText, cabinets) {
      const list = cabinets.map(c => `- ${c.slug}: ${c.name}`).join('\n');
      const res = await client.beta.messages.parse({
        model,
        max_tokens: 2000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: betaZodOutputFormat(AiAnswer) },
        system: SYSTEM,
        messages: [{
          role: 'user',
          content: `Archivadores:\n${list}\n\n<documento>\n${maskedText}\n</documento>`,
        }],
      });
      if (res.stop_reason === 'refusal') return null;
      return res.parsed_output ?? null;
    },
  };
}
