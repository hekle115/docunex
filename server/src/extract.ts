/** Extrae el texto de un archivo. Sin OCR en esta versión: un escaneo sin texto devuelve ''. */
export async function extractText(data: Buffer, mime: string, filename: string): Promise<string> {
  const lower = filename.toLowerCase();
  try {
    if (mime === 'application/pdf' || lower.endsWith('.pdf')) {
      const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const { text } = await pdfText(pdf, { mergePages: true });
      return clean(text);
    }
    if (mime.startsWith('text/') || /\.(txt|csv|md|eml)$/.test(lower)) {
      return clean(data.toString('utf8'));
    }
  } catch {
    return '';
  }
  return '';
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
