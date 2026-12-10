import type { OcrEngine } from './ocr.js';

export interface ExtractOptions {
  ocr?: OcrEngine | null;
  /** Páginas como máximo a las que se aplica OCR. */
  ocrMaxPages?: number;
}

/** Extrae el texto de un archivo. Si es un escaneo y hay OCR, lo reconoce. */
export async function extractText(data: Buffer, mime: string, filename: string, opts: ExtractOptions = {}): Promise<string> {
  const lower = filename.toLowerCase();
  try {
    if (mime === 'application/pdf' || lower.endsWith('.pdf')) return clean(await pdfText(data, opts));
    if (mime.startsWith('text/') || /\.(txt|csv|md|eml)$/.test(lower)) return clean(data.toString('utf8'));
    if ((mime === 'image/jpeg' || mime === 'image/png') && opts.ocr) return clean(await opts.ocr.image(data));
  } catch (e) {
    if (process.env.DOCUORD_DEBUG) console.error('[extract]', e);
    return '';
  }
  return '';
}

async function pdfText(data: Buffer, opts: ExtractOptions): Promise<string> {
  const { extractText: getText, getDocumentProxy, renderPageAsImage } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(data));
  const { text } = await getText(pdf, { mergePages: false });
  const pages = text as string[];
  if (!opts.ocr) return pages.join('\n\n');
  // Las páginas casi sin texto son imágenes (escaneos de la copiadora): se reconocen con OCR.
  const max = opts.ocrMaxPages ?? 30;
  let done = 0;
  for (let i = 0; i < pages.length && done < max; i++) {
    if (pages[i].replace(/\s/g, '').length >= 20) continue;
    const png = await renderPageAsImage(pdf, i + 1, { canvasImport: () => import('@napi-rs/canvas'), scale: 3 });
    pages[i] = await opts.ocr.image(png);
    done++;
  }
  return pages.join('\n\n');
}

function clean(s: string): string {
  return s.replace(/\u0000/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 500_000);
}

export function sniffMime(data: Buffer, declared: string, filename: string): string {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (/\.txt$/i.test(filename)) return 'text/plain';
  return declared || 'application/octet-stream';
}
